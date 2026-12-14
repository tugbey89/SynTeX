import { useEffect, useMemo, useState } from 'react';
import { diffLines, type LineOp } from '../../../shared/diff.ts';
import { api, type FileVersion } from '../api';
import { Dialog, useAsyncAction } from './Dialog';
import { keys } from '../lib/platform';

interface Props {
  project: string;
  path: string;
  /** The editor's current text of the file (unsaved changes included) */
  current: () => string;
  /** Puts a version's text into the editor (undoable) and saves it */
  onRestore: (text: string) => Promise<void>;
  onClose: () => void;
}

const KIND: Record<FileVersion['kind'], string> = {
  auto: 'saved',
  manual: 'version',
  original: 'original',
  restore: 'before restore',
  conflict: 'sync conflict',
  convert: 'before conversion',
};

const KIND_TITLE: Record<FileVersion['kind'], string> = {
  auto: 'Saved automatically (saves within 5 minutes are merged)',
  manual: 'Saved with "Save version now"',
  original: 'The file as it was before SynTeX first saved it',
  restore: 'The text that a restore replaced',
  conflict: 'A version Google Drive sync couldn\'t merge with yours: compare and restore what you need',
  convert: 'The text that a journal conversion wrote over',
};

function when(t: number): string {
  const d = new Date(t);
  const mins = Math.round((Date.now() - t) / 60000);
  const rel = mins < 1 ? 'just now' : mins < 60 ? `${mins} min ago` : mins < 48 * 60 ? `${Math.round(mins / 60)} h ago` : '';
  const date = d.toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  return rel ? `${date} · ${rel}` : date;
}

type Hunk = { ops: LineOp[]; skipped: number };

/** Changed lines with two lines of context; long unchanged stretches are folded. */
function hunks(ops: LineOp[], context = 2): Hunk[] {
  const keep = ops.map(() => false);
  ops.forEach((o, i) => {
    if (o.op === 'eq') return;
    for (let k = Math.max(0, i - context); k <= Math.min(ops.length - 1, i + context); k++) keep[k] = true;
  });
  const out: Hunk[] = [];
  let skipped = 0;
  let cur: LineOp[] | null = null;
  ops.forEach((o, i) => {
    if (!keep[i]) {
      if (cur) {
        out.push({ ops: cur, skipped });
        cur = null;
        skipped = 0;
      }
      skipped++;
      return;
    }
    (cur ??= []).push(o);
  });
  if (cur) out.push({ ops: cur, skipped });
  return out;
}

export function HistoryDialog({ project, path, current, onRestore, onClose }: Props) {
  const [versions, setVersions] = useState<FileVersion[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [now] = useState(current);
  const load = useAsyncAction();
  const act = useAsyncAction();

  const refresh = async (select?: string | null) => {
    const v = await api.history(project, path);
    setVersions(v);
    setSelected((s) => select ?? s ?? v[0]?.id ?? null);
  };

  useEffect(() => {
    load.run(() => refresh());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project, path]);

  useEffect(() => {
    setText(null);
    if (!selected) return;
    let cancelled = false;
    api
      .historyVersion(project, path, selected)
      .then((t) => !cancelled && setText(t))
      .catch((e) => !cancelled && load.setError((e as Error).message));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project, path, selected]);

  // What restoring would do to the current text
  const diff = useMemo(() => (text === null ? null : diffLines(now, text)), [now, text]);
  const added = diff?.filter((o) => o.op === 'ins').length ?? 0;
  const removed = diff?.filter((o) => o.op === 'del').length ?? 0;
  const same = diff !== null && added === 0 && removed === 0;

  const saveNow = () =>
    act.run(async () => {
      const r = await api.saveVersion(project, path, current(), 'manual');
      await refresh(r.id);
    });

  const restore = () =>
    act.run(async () => {
      if (text === null) return;
      await onRestore(text);
      onClose();
    });

  return (
    <Dialog
      title={`History: ${path}`}
      wide
      onClose={onClose}
      footer={
        <>
          <span className="footer-note">Versions are kept in the project's .syntex/history folder.</span>
          <button onClick={saveNow} disabled={act.busy}>
            Save version now
          </button>
          <button onClick={onClose}>Close</button>
          <button className="primary" onClick={restore} disabled={act.busy || text === null || same}>
            Restore this version
          </button>
        </>
      }
    >
      {(load.error || act.error) && <p className="form-error">{load.error ?? act.error}</p>}
      {versions && !versions.length && (
        <p className="muted">
          No versions yet. A version is saved each time the file is saved (saves within 5 minutes are merged), or with "Save
          version now".
        </p>
      )}
      {versions && versions.length > 0 && (
        <div className="history">
          <ul className="history-list">
            {versions.map((v) => (
              <li key={v.id} className={v.id === selected ? 'active' : ''} onClick={() => setSelected(v.id)}>
                <span>{when(v.time)}</span>
                <span className={`history-kind ${v.kind}`} title={KIND_TITLE[v.kind]}>
                  {KIND[v.kind]}
                </span>
                <span className="muted">{v.lines} lines</span>
              </li>
            ))}
          </ul>
          <div className="history-diff">
            {diff === null ? (
              <p className="muted">Loading…</p>
            ) : same ? (
              <p className="muted">This version is the same as the current text.</p>
            ) : (
              <>
                <p className="hint">
                  Restoring replaces the current text: <span className="del-count">−{removed}</span> lines go,{' '}
                  <span className="ins-count">+{added}</span> lines come back. You can undo it with {keys('Ctrl+Z')}, and the current text
                  is kept as a "before restore" version.
                </p>
                {hunks(diff).map((h, i) => (
                  <div key={i}>
                    {h.skipped > 0 && <div className="hunk-gap">⋯ {h.skipped} unchanged lines</div>}
                    <pre className="line-diff">
                      {h.ops.map((o, k) => (
                        <div key={k} className={o.op}>
                          <span className="ln">{o.op === 'ins' ? '' : o.a}</span>
                          <span className="mark">{o.op === 'del' ? '−' : o.op === 'ins' ? '+' : ' '}</span>
                          {o.line || ' '}
                        </div>
                      ))}
                    </pre>
                  </div>
                ))}
              </>
            )}
          </div>
        </div>
      )}
    </Dialog>
  );
}
