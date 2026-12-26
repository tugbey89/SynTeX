import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { readable } from '../../../shared/citeCheck.ts';
import { api, type ChangePoint, type PaperChange, type ResponseState } from '../api';
import { Dialog } from './Dialog';
import { KIND, when } from './HistoryDialog';

interface Props {
  project: string;
  /** .tex files that are documents of their own; the main file first */
  documents: string[];
  aiReady: boolean;
  onSetUpAi: () => void;
  /** Saves the files, as the server reads them from the disk */
  beforeStart: () => Promise<void>;
  onGoTo: (file: string, line: number) => void;
  /** The letter was written to this file */
  onDone: (r: { path: string; plain: boolean; problem: string | null }) => Promise<void>;
  onClose: () => void;
}

type Item = ResponseState['items'][number];

/** Comments drafted in one request, so that each gets enough attention */
const PER_REQUEST = 6;
const SAVE_DELAY = 800;
const DONE: Record<NonNullable<Item['done']>, string> = { yes: '✓ Answered', partly: '◐ Partly done', no: '✕ Still to do', none: 'Nothing asked' };

/** The referees' comments one by one, each with the changes that answer it and a reply, made into a letter. */
export function ResponseDialog({ project, documents, aiReady, onSetUpAi, beforeStart, onGoTo, onDone, onClose }: Props) {
  const [state, setState] = useState<ResponseState | null>(null);
  const [points, setPoints] = useState<ChangePoint[]>([]);
  const [changes, setChanges] = useState<PaperChange[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const ctrl = useRef<AbortController | null>(null);
  const start = useRef(beforeStart);
  start.current = beforeStart;

  // --- Kept as it's written ---

  const unsaved = useRef<ResponseState | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const save = useCallback(async () => {
    clearTimeout(timer.current);
    const s = unsaved.current;
    unsaved.current = null;
    if (s) await api.saveResponse(project, s).catch((e) => setError(`Your replies couldn’t be saved: ${(e as Error).message}`));
  }, [project]);
  const update = (fn: (s: ResponseState) => ResponseState) =>
    setState((s) => {
      if (!s) return s;
      const next = fn(s);
      unsaved.current = next;
      clearTimeout(timer.current);
      timer.current = setTimeout(() => void save(), SAVE_DELAY);
      return next;
    });
  const setItem = (id: string, more: Partial<Item>) => update((s) => ({ ...s, items: s.items.map((i) => (i.id === id ? { ...i, ...more } : i)) }));

  useEffect(() => {
    let gone = false;
    void (async () => {
      const saved = await api.response(project).catch(() => null);
      if (gone) return;
      const usable = saved && Array.isArray(saved.items) && documents.includes(saved.main);
      setState(usable ? saved : { main: documents[0], text: saved?.text ?? '', against: null, items: [] });
    })();
    return () => {
      gone = true;
      ctrl.current?.abort();
      void save();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project]);

  const main = state?.main;
  useEffect(() => {
    if (!main) return;
    let gone = false;
    void (async () => {
      try {
        await start.current();
        const next = await api.changePoints(project, main);
        if (!gone) setPoints(next);
      } catch (e) {
        if (!gone) setError((e as Error).message);
      }
    })();
    return () => {
      gone = true;
    };
  }, [project, main]);

  // --- What changed since the version they read ---

  const against = state?.against ?? null;
  const loadChanges = useCallback(async (): Promise<PaperChange[]> => {
    if (!main || !against) return [];
    await start.current();
    const next = await api.paperChanges(project, main, against);
    setChanges(next);
    return next;
  }, [project, main, against]);
  useEffect(() => {
    setChanges(null);
    loadChanges().catch((e) => setError((e as Error).message));
  }, [loadChanges]);
  const byId = useMemo(() => new Map(changes?.map((c) => [c.id, c])), [changes]);

  // --- The AI's part ---

  const run = async (label: string, task: (signal: AbortSignal) => Promise<void>) => {
    if (!aiReady) return onSetUpAi();
    const c = (ctrl.current = new AbortController());
    setBusy(label);
    setError(null);
    try {
      await task(c.signal);
    } catch (e) {
      if (!c.signal.aborted) setError((e as Error).message);
    }
    if (ctrl.current === c) setBusy(null);
  };
  const split = () =>
    run('Splitting the comments…', async (signal) => {
      const items = await api.splitComments(project, state!.text, signal);
      if (!signal.aborted) update((s) => ({ ...s, items }));
    });
  const draft = (ids: string[]) =>
    run('Drafting…', async (signal) => {
      const known = await loadChanges();
      const todo = state!.items.filter((i) => ids.includes(i.id));
      for (let n = 0; n < todo.length; n += PER_REQUEST) {
        if (todo.length > PER_REQUEST) setBusy(`Drafting replies ${n + 1}–${Math.min(n + PER_REQUEST, todo.length)} of ${todo.length}…`);
        const part = todo.slice(n, n + PER_REQUEST).map(({ id, reviewer, comment }) => ({ id, reviewer, comment }));
        const replies = await api.draftReplies(project, state!.main, part, known, signal);
        if (signal.aborted) return;
        const got = new Map(replies.map((r) => [r.id, r]));
        update((s) => ({ ...s, items: s.items.map((i) => ({ ...i, ...got.get(i.id) })) }));
      }
    });
  const letter = async () => {
    setBusy('Making the letter…');
    setError(null);
    try {
      await save();
      const known = await loadChanges();
      const here = new Set(known.map((c) => c.id));
      const r = await api.makeLetter(project, state!.main, state!.items.map((i) => ({ id: i.id, reviewer: i.reviewer, comment: i.comment, reply: i.reply ?? '', changes: (i.changes ?? []).filter((c) => here.has(c)) })), known);
      await onDone(r);
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(null);
  };

  const items = state?.items ?? [];
  const empty = items.filter((i) => !i.reply?.trim());
  const open = items.filter((i) => i.done === 'no' || i.done === 'partly' || /\[AUTHORS:/.test(i.reply ?? ''));
  const nameOf = (c: PaperChange) => `${c.section || c.file} · ${readable(c.now || c.old).slice(0, 60)}…`;
  const others = documents.filter((d) => d !== main);
  let lastReviewer = '';
  let number = 0;

  return (
    <Dialog
      title="Answer the referees"
      wide
      onClose={onClose}
      footer={
        <>
          <span className="footer-note">
            {busy ? (
              <>
                <span className="spinner" /> {busy}
              </>
            ) : items.length ? (
              `${items.length} comments · ${empty.length ? `${empty.length} without a reply` : 'all have a reply'}${open.length ? ` · ${open.length} to finish` : ''}`
            ) : (
              'Your paper isn’t changed.'
            )}
          </span>
          {busy && busy !== 'Making the letter…' ? <button onClick={() => ctrl.current?.abort()}>Stop</button> : <button onClick={onClose}>Close</button>}
          {items.length ? (
            <button className="primary" onClick={() => void letter()} disabled={!!busy}>
              Make the letter (.tex)
            </button>
          ) : (
            <button className="primary" onClick={() => void split()} disabled={!!busy || !state?.text.trim()}>
              Split the comments
            </button>
          )}
        </>
      }
    >
      <div className="response">
        {error && <p className="form-error">{error}</p>}
        {state && (
          <div className="response-setup">
            {documents.length > 1 && (
              <label className="field">
                <span>Paper</span>
                <select value={state.main} disabled={!!busy} onChange={(e) => update((s) => ({ ...s, main: e.target.value, against: null }))}>
                  {documents.map((d) => (
                    <option key={d}>{d}</option>
                  ))}
                </select>
              </label>
            )}
            <label className="field">
              <span>The version the referees read</span>
              <select
                value={against ? JSON.stringify(against) : ''}
                disabled={!!busy}
                onChange={(e) => update((s) => ({ ...s, against: e.target.value ? (JSON.parse(e.target.value) as ResponseState['against']) : null }))}
              >
                <option value="">Choose it to link the replies to your changes…</option>
                {against && 'time' in against && !points.some((p) => p.time === against.time) && <option value={JSON.stringify(against)}>{when(against.time)}</option>}
                {[...new Map(points.map((p) => [p.time, p])).values()].map((p) => (
                  <option key={p.time} value={JSON.stringify({ time: p.time })}>
                    {when(p.time)} · {KIND[p.kind]} · {p.file}
                  </option>
                ))}
                {others.map((d) => (
                  <option key={d} value={JSON.stringify({ file: d })}>
                    The file {d}
                  </option>
                ))}
              </select>
            </label>
            {against && changes && <p className="muted">{changes.length ? `${changes.length} passages have changed since.` : 'Nothing has changed in the text since that version.'}</p>}
          </div>
        )}
        {state && !items.length && (
          <label className="field">
            <span>The editor’s letter or the referees’ comments</span>
            <textarea rows={14} value={state.text} disabled={!!busy} placeholder="Paste the whole text here" onChange={(e) => update((s) => ({ ...s, text: e.target.value }))} />
          </label>
        )}
        {items.length > 0 && (
          <div className="response-tools">
            <button onClick={() => void draft((empty.length ? empty : items).map((i) => i.id))} disabled={!!busy} title={empty.length ? undefined : 'Your replies are replaced'}>
              {empty.length === items.length ? 'Draft all replies' : empty.length ? `Draft the ${empty.length} missing` : 'Draft them all again'}
            </button>
            {asking ? (
              <>
                <span>This removes the replies.</span>
                <button className="danger" onClick={() => (setAsking(false), update((s) => ({ ...s, items: [] })))}>
                  Start again
                </button>
                <button onClick={() => setAsking(false)}>Keep them</button>
              </>
            ) : (
              <button className="link" disabled={!!busy} onClick={() => setAsking(true)}>
                Other comments…
              </button>
            )}
          </div>
        )}
        {items.map((i) => {
          const first = i.reviewer !== lastReviewer;
          number = first ? 1 : number + 1;
          lastReviewer = i.reviewer;
          // A gap left for the authors: not answered yet
          const done = i.done === 'yes' && /\[AUTHORS:/.test(i.reply ?? '') ? 'partly' : i.done;
          const linked = (i.changes ?? []).filter((c) => byId.has(c));
          return (
            <section key={i.id} className="response-item">
              {first && <h4>{i.reviewer}</h4>}
              <div className="response-comment">
                <b>{number}.</b> {i.comment.replace(new RegExp(`^\\(?${number}[.)]\\s+`), '')}
              </div>
              {done && <div className={`response-done ${done}`}>{DONE[done]}</div>}
              {i.todo && <div className="response-todo">To do: {i.todo}</div>}
              <textarea
                rows={Math.min(12, Math.max(3, Math.ceil((i.reply?.length ?? 0) / 110) + 1))}
                value={i.reply ?? ''}
                disabled={!!busy}
                placeholder="Your reply"
                aria-label={`Reply to ${i.reviewer}, comment ${number}`}
                onChange={(e) => setItem(i.id, { reply: e.target.value })}
              />
              <div className="response-links">
                {linked.map((id) => {
                  const c = byId.get(id)!;
                  return (
                    <span key={id} className="response-link">
                      <button className="link" title={`${c.file}, line ${c.line}\n\n${readable(c.now || c.old).slice(0, 600)}`} onClick={() => onGoTo(c.file, c.line)}>
                        {c.section || c.file}:{c.line}
                      </button>
                      <button className="link" aria-label="Unlink this change" title="Unlink this change" disabled={!!busy} onClick={() => setItem(i.id, { changes: linked.filter((x) => x !== id) })}>
                        ×
                      </button>
                    </span>
                  );
                })}
                {!!changes?.length && (
                  <select value="" disabled={!!busy} aria-label="Link a change" onChange={(e) => e.target.value && setItem(i.id, { changes: [...linked, e.target.value] })}>
                    <option value="">Link a change…</option>
                    {changes.filter((c) => !linked.includes(c.id)).map((c) => (
                      <option key={c.id} value={c.id}>
                        {nameOf(c)}
                      </option>
                    ))}
                  </select>
                )}
                <button className="link" disabled={!!busy} onClick={() => void draft([i.id])}>
                  {i.reply ? 'Draft again' : 'Draft a reply'}
                </button>
              </div>
            </section>
          );
        })}
      </div>
    </Dialog>
  );
}
