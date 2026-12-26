/**
 * The citations column: every sentence that cites something, and whether the cited papers say so.
 * Papers are read from the PDFs in the folder next to the .tex file; one without a PDF is checked
 * against its abstract. The check itself is on the server (server/src/citations.ts).
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { MIN_TEXT, citeLabel, matchPdfs, readable, type CitePlace, type CitedWork, type SourcePdf, type Verdict } from '../../../shared/citeCheck.ts';
import { api, type CitationResult, type CitationState, type FileEntry, type SourceResult } from '../api';
import type { CiteEntry } from '../lib/bibDisplay';
import { findPdf } from '../lib/findPdf';
import { useSourceSearch, type ReadCandidate, type SourceSearch as Search } from '../lib/sourceFinder';
import { usePdfTranslate } from '../lib/pdfTranslate';
import { readPdfText } from '../lib/sourceText';
import { Icon } from './Icon';
import type { PdfStart } from './PdfViewer';
import { SourceSearch } from './SourceSearch';
import { TranslateArea, selectionIn } from './TranslateArea';

export type CitedEntry = CiteEntry & { eprint: string | null };

interface Props {
  project: string;
  /** The document whose citations these are */
  main: string;
  places: CitePlace[];
  /** The .bib entries of the cited keys */
  entries: Map<string, CitedEntry>;
  /** The project's files: PDFs that come or go are noticed */
  files: FileEntry[];
  /** Changes with every compile, which can renumber the references */
  compiled: number;
  /** The sentence the cursor is in */
  current: CitePlace | null;
  onOpen: (place: CitePlace) => void;
  onShowSource: (path: string, start: PdfStart) => void;
  onShowInBib: (entry: CiteEntry) => void;
  /** Puts PDFs in the folder; returns their paths */
  onAddPdfs: (folder: string, files: File[]) => Promise<string[]>;
  /** Every reference in the .bib files, cited or not */
  library: () => CitedEntry[];
  /** Every sentence of the document as it is now */
  sentences: () => CitePlace[];
  /** Cites a paper that was found in place of `old` (null: at the end of the sentence); returns its key */
  onUseSource: (place: CitePlace, old: string | null, found: ReadCandidate, beside: boolean) => Promise<string>;
  aiReady: boolean;
  onSetUpAi: () => void;
  lead: ReactNode;
}

type Filter = 'all' | 'problems' | 'unchecked' | 'claims';

/** Sources checked at the same time */
const AT_ONCE = 3;
/** Sentences sent at once, so the answer to each stays careful */
const PER_REQUEST = 25;
/** So many failures in a row aren't about one source: the rest isn't tried */
const GIVE_UP = 3;

const VERDICT: Record<Verdict, { label: string; mark: string }> = {
  supports: { label: 'Supported', mark: '✓' },
  partly: { label: 'Partly', mark: '◐' },
  contradicts: { label: 'Contradicted', mark: '✕' },
  'not-found': { label: 'Not found', mark: '?' },
};

const id = (p: CitePlace) => `${p.file}:${p.from}`;
/** Stays the same while text above it changes */
const cardId = (p: CitePlace) => `${p.file}:${p.sentence}`;
const sourceId = (p: CitePlace, key: string) => `${cardId(p)}\n${key}`;
const toWork = (key: string, e: CitedEntry): CitedWork => ({ key, title: e.title === key ? '' : e.title, authors: e.authors, year: e.year, doi: e.doi, eprint: e.eprint, abstract: e.abstract });
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "Li 2026" */
const shortName = (key: string, e: CitedEntry | undefined) => {
  const first = e?.authors.split(',')[0].replace(/…$/, '').replace(/^\p{Lu}+ (?=\p{L})/u, '');
  return first ? `${first} ${e!.year}`.trim() : key;
};

export function CitationPanel({ project, main, places, entries, files, compiled, current, onOpen, onShowSource, onShowInBib, onAddPdfs, library, sentences, onUseSource, aiReady, onSetUpAi, lead }: Props) {
  const [state, setState] = useState<CitationState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reading, setReading] = useState<{ done: number; total: number } | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  /** The card clicked; null: the cursor's sentence is the one being looked at */
  const [picked, setPicked] = useState<string | null>(null);
  /** Sentences and sources opened (true) or closed (false) with their arrows. The others: the sentence being looked at is open. */
  const [arrows, setArrows] = useState<Map<string, boolean>>(new Map());
  const translate = usePdfTranslate();
  const [running, setRunning] = useState<Set<string>>(new Set());
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  /** Why a source couldn't be checked */
  const [failed, setFailed] = useState<Map<string, string>>(new Map());
  const alive = useRef(true);
  const stop = useRef<AbortController | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const addFor = useRef<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      stop.current?.abort();
    };
  }, []);

  // --- The PDFs: their list, and the text of those not read yet ---

  const loads = useRef(0);
  const load = useCallback(async () => {
    const n = ++loads.current;
    try {
      const s = await api.citations(project, main);
      if (!alive.current || n !== loads.current) return;
      // A result that came in while the list was on its way stays
      setState((old) => {
        const newer = Object.entries(old?.results ?? {}).filter(([k, r]) => r.at > (s.results[k]?.at ?? 0));
        return { ...s, results: { ...s.results, ...Object.fromEntries(newer) } };
      });
      setError(null);
    } catch (e) {
      if (alive.current && n === loads.current) setError((e as Error).message);
    }
  }, [project, main]);
  const pdfFiles = useMemo(() => files.filter((f) => /\.pdf$/i.test(f.path)).map((f) => `${f.path}:${f.size}:${f.mtime}`).join('\n'), [files]);
  useEffect(() => void load(), [load, pdfFiles, compiled]);

  const unread = useMemo(() => state?.pdfs.filter((p) => !p.head) ?? [], [state]);
  const unreadKey = unread.map((p) => `${p.path}:${p.mtime}`).join('\n');
  useEffect(() => {
    if (!unread.length) return;
    const ctrl = new AbortController();
    const queue = [...unread];
    let done = 0;
    setReading({ done, total: queue.length });
    const update = (pdf: SourcePdf) => setState((s) => s && { ...s, pdfs: s.pdfs.map((p) => (p.path === pdf.path ? pdf : p)) });
    const work = async () => {
      for (let pdf = queue.shift(); pdf && !ctrl.signal.aborted; pdf = queue.shift()) {
        let pages: string[] = [];
        try {
          pages = await readPdfText(api.rawUrl(project, pdf.path, pdf.mtime), ctrl.signal);
        } catch {
          // Damaged or locked with a password: it counts as a PDF without text
        }
        if (ctrl.signal.aborted) return;
        try {
          kept.push(await api.keepSourceText(project, pdf, pages));
        } catch {
          kept.push({ ...pdf, head: [] }); // moved or replaced meanwhile: the next list tells
        }
        done++;
        if (!ctrl.signal.aborted) setReading({ done, total: unread.length });
      }
    };
    // The list is updated at the end: doing it after each PDF would start this again
    const kept: SourcePdf[] = [];
    void Promise.all([work(), work()]).then(() => {
      if (ctrl.signal.aborted) return;
      setReading(null);
      kept.forEach(update);
    });
    return () => {
      ctrl.abort();
      setReading(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project, unreadKey]);

  // --- What is known about each citation ---

  const works = useMemo(() => {
    const m = new Map<string, CitedWork>();
    for (const [key, e] of entries) m.set(key, toWork(key, e));
    return m;
  }, [entries]);
  const pdfOf = useMemo(() => (state ? matchPdfs([...works.values()], state.pdfs, state.chosen) : new Map<string, string>()), [works, state]);
  const pdfs = useMemo(() => new Map(state?.pdfs.map((p) => [p.path, p])), [state]);
  /** The PDF a check would read: a scanned one has nothing to read */
  const textOf = useCallback(
    (key: string) => {
      const path = pdfOf.get(key);
      return path && (pdfs.get(path)?.chars ?? 0) >= MIN_TEXT ? path : null;
    },
    [pdfOf, pdfs],
  );
  const resultOf = useCallback(
    (place: CitePlace, key: string): { source: SourceResult; item: CitationResult; old: boolean } | null => {
      const source = state?.results[key];
      const item = source?.places.find((x) => x.sentence === place.sentence);
      return source && item ? { source, item, old: source.pdf !== textOf(key) } : null;
    },
    [state, textOf],
  );
  const needs = useCallback((place: CitePlace, key: string) => works.has(key) && resultOf(place, key)?.old !== false, [works, resultOf]);

  const folder = state?.folder;
  const cited = useMemo(() => [...new Set(places.flatMap((p) => p.keys))], [places]);
  const todo = useMemo(() => cited.filter((k) => places.some((p) => p.keys.includes(k) && needs(p, k))), [cited, places, needs]);
  const isProblem = useCallback(
    (p: CitePlace) =>
      p.keys.some((k) => {
        const r = resultOf(p, k);
        return !works.has(k) || (r && r.item.verdict !== 'supports');
      }),
    [resultOf, works],
  );
  const problems = useMemo(() => places.filter(isProblem), [places, isProblem]);
  const unchecked = useMemo(() => places.filter((p) => p.keys.some((k) => needs(p, k))), [places, needs]);
  const shown = filter === 'problems' ? problems : filter === 'unchecked' ? unchecked : places;

  // --- Checking ---

  const latest = useRef({ places, works, needs, textOf });
  latest.current = { places, works, needs, textOf };

  /** `again`: also the sentences that have a result. `only`: just this sentence */
  const check = async (keys: string[], again = false, only?: CitePlace) => {
    if (!aiReady) return onSetUpAi();
    if (stop.current || !keys.length) return;
    const ctrl = new AbortController();
    stop.current = ctrl;
    const queue = [...keys];
    let done = 0;
    let inARow = 0;
    setError(null);
    setFailed((f) => new Map([...f].filter(([k]) => !keys.includes(k))));
    setProgress({ done, total: keys.length });
    const one = async (key: string) => {
      const now = latest.current;
      const work = now.works.get(key);
      const seen = new Set<string>();
      const mine = now.places.filter((p) => p.keys.includes(key) && (only ? p.sentence === only.sentence : again || now.needs(p, key)) && !seen.has(p.sentence) && seen.add(p.sentence));
      const pdf = now.textOf(key);
      for (let i = 0; work && i < mine.length; i += PER_REQUEST) {
        const { result } = await api.checkCitation(
          project,
          { work, pdf, places: mine.slice(i, i + PER_REQUEST).map(({ sentence, before, after }) => ({ sentence, before, after })) },
          ctrl.signal,
        );
        if (!alive.current) return;
        if (!result) return void setFailed((f) => new Map(f).set(key, 'There’s no PDF with text and no abstract to check this against. Add its PDF.'));
        setState((s) => s && { ...s, results: { ...s.results, [key]: result } });
      }
    };
    const work = async () => {
      for (let key = queue.shift(); key !== undefined && !ctrl.signal.aborted; key = queue.shift()) {
        const k = key;
        setRunning((r) => new Set(r).add(k));
        try {
          await one(k);
          inARow = 0;
        } catch (e) {
          if (!ctrl.signal.aborted && alive.current) {
            setFailed((f) => new Map(f).set(k, (e as Error).message));
            if (++inARow >= GIVE_UP && queue.length) {
              setError(`Stopped after ${GIVE_UP} failures in a row: ${(e as Error).message}`);
              ctrl.abort();
            }
          }
        }
        if (!alive.current) return;
        setRunning((r) => new Set([...r].filter((x) => x !== k)));
        setProgress({ done: ++done, total: keys.length });
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, work));
    stop.current = null;
    if (alive.current) setProgress(null);
  };

  // --- Finding the PDFs that aren't there ---

  const missing = useMemo(() => cited.filter((k) => works.has(k) && !pdfOf.has(k)), [cited, works, pdfOf]);
  const [finding, setFinding] = useState<{ done: number; total: number } | null>(null);
  const findStop = useRef<AbortController | null>(null);
  /** No free copy of these was found */
  const [notFree, setNotFree] = useState<Set<string>>(new Set());
  const [foundNote, setFoundNote] = useState<string | null>(null);
  useEffect(() => () => findStop.current?.abort(), []);

  const findPdfs = async (keys: string[]) => {
    if (findStop.current || !folder || !keys.length) return;
    const ctrl = new AbortController();
    findStop.current = ctrl;
    const queue = [...keys];
    const got: { key: string; file: File }[] = [];
    const none: string[] = [];
    let problem: string | null = null;
    let done = 0;
    setError(null);
    setFoundNote(null);
    setFinding({ done, total: keys.length });
    const work = async () => {
      for (let key = queue.shift(); key !== undefined && !ctrl.signal.aborted; key = queue.shift()) {
        try {
          const found = await findPdf(works.get(key)!, ctrl.signal);
          if (found) got.push({ key, file: found.file });
          else none.push(key);
        } catch (e) {
          if (!ctrl.signal.aborted) problem = (e as Error).message;
        }
        if (alive.current) setFinding({ done: ++done, total: keys.length });
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, work));
    findStop.current = null;
    if (!alive.current) return;
    try {
      // Stopped or not, what was found is kept
      if (got.length) await onAddPdfs(folder.path, got.map((g) => g.file));
      // "None of these" was said of the PDFs there were before
      for (const { key } of got) if (state?.chosen[key] === null) await api.chooseSourcePdf(project, key, undefined);
      if (got.length) await load();
      setNotFree((s) => new Set([...s, ...none]));
      setFoundNote(`${got.length ? `${count(got.length, 'PDF')} added to ${folder.path}/.` : 'No free PDF was found.'}${none.length && got.length ? ` ${none.length} ${none.length === 1 ? 'isn’t' : 'aren’t'} free: open its sentence for the publisher’s page.` : ''}${problem ? ` Some couldn’t be looked up: ${problem}` : ''}`);
    } catch (e) {
      setError(`Couldn't add the PDFs: ${(e as Error).message}`);
    }
    setFinding(null);
  };

  // --- A better source ---

  const { searches, search, stop: stopSearch, forget } = useSourceSearch(project);
  const searchId = (p: CitePlace, key: string | null) => `${key ?? ''}\n${p.sentence}`;
  const lookFor = (p: CitePlace, key: string | null, now: { title: string; reason: string } | null) => {
    if (!aiReady) return onSetUpAi();
    const own = library().map((e) => toWork(e.key, e)).filter((w) => w.title && !p.keys.includes(w.key));
    const ownPdfs = state ? matchPdfs([...works.values(), ...own.filter((o) => !works.has(o.key))], state.pdfs, state.chosen) : new Map<string, string>();
    void search(searchId(p, key), {
      place: p,
      key,
      now,
      cited: p.keys.flatMap((k) => works.get(k)?.doi ?? []),
      own,
      pdfOf: (k) => {
        const path = ownPdfs.get(k);
        return path && (pdfs.get(path)?.chars ?? 0) >= MIN_TEXT ? path : null;
      },
    });
  };
  const useFound = async (p: CitePlace, old: string | null, c: ReadCandidate, beside: boolean) => {
    const key = await onUseSource(p, old, c, beside);
    forget(searchId(p, old));
    if (c.file && folder) {
      const [path] = await onAddPdfs(folder.path, [c.file]);
      if (path) await choose(key, path);
    }
  };

  // --- Statements without a source ---

  const [claiming, setClaiming] = useState(false);
  const claimStop = useRef<AbortController | null>(null);
  useEffect(() => () => claimStop.current?.abort(), []);
  const findClaims = async () => {
    if (!aiReady) return onSetUpAi();
    const ctrl = (claimStop.current = new AbortController());
    setClaiming(true);
    setError(null);
    try {
      const claims = await api.checkClaims(project, main, sentences().map((s) => s.sentence), ctrl.signal);
      if (alive.current) setState((s) => s && { ...s, claims });
    } catch (e) {
      if (!ctrl.signal.aborted && alive.current) setError((e as Error).message);
    }
    if (alive.current) setClaiming(false);
  };
  const setFine = async (sentence: string, fine: boolean) => {
    setState((s) => s && { ...s, fine: [...s.fine.filter((x) => x !== sentence), ...(fine ? [sentence] : [])] });
    try {
      await api.markFine(project, sentence, fine);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  // A sentence that got its citation, or was rewritten, isn't there any more. `places` changes with the text.
  const claims = useMemo(() => {
    if (!state?.claims?.items.length) return [];
    const now = new Map(sentences().map((s) => [s.sentence, s]));
    return state.claims.items.flatMap((c) => (now.has(c.sentence) ? [{ ...c, place: now.get(c.sentence)! }] : []));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state?.claims, places]);
  const openClaims = claims.filter((c) => !state?.fine.includes(c.sentence));
  const fineClaims = claims.filter((c) => state?.fine.includes(c.sentence));

  // --- Following the cursor ---

  const at = current && id(current);
  const active = picked ?? at;
  /** Going to a sentence opens it, also after its arrow closed it */
  const look = (p: CitePlace) => setArrows((m) => (m.get(cardId(p)) === false ? new Map([...m].filter(([k]) => k !== cardId(p))) : m));
  const isOpen = (p: CitePlace) => arrows.get(cardId(p)) ?? active === id(p);
  /** The sources in it follow again */
  const toggleCard = (p: CitePlace) => {
    const open = !isOpen(p);
    setArrows((m) => new Map([...m].filter(([k]) => !k.startsWith(`${cardId(p)}\n`))).set(cardId(p), open));
  };
  const goTo = (p: CitePlace) => {
    setPicked(id(p));
    look(p);
    onOpen(p);
  };
  /** Only a closed card reacts to a click: an open one is there to read, select and translate from */
  const onCard = (e: React.MouseEvent<HTMLElement>, p: CitePlace) => {
    if (!isOpen(p)) onSingleClick(e, translate, () => goTo(p));
  };
  const cardHead = (p: CitePlace) => (
    <div className="check-where">
      <button className="link" onClick={(e) => (e.stopPropagation(), goTo(p))} title="Go to the sentence in the source">
        {p.file === main ? '' : `${p.file} · `}line {p.line}
      </button>
      <Arrow open={isOpen(p)} what="sentence" onToggle={() => toggleCard(p)} />
    </div>
  );
  const translateTitle = translate ? 'Double-click a word or drag over text: translate it' : undefined;
  useEffect(() => {
    if (!at) return;
    setPicked(null);
    look(current);
    list.current?.querySelector(`[data-place="${CSS.escape(at)}"]`)?.scrollIntoView({ block: 'nearest' });
    // Only when the cursor comes to another sentence
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [at]);

  const addPdfs = (key: string | null) => {
    addFor.current = key;
    picker.current?.click();
  };
  const choose = async (key: string, path: string | null | undefined) => {
    try {
      await api.chooseSourcePdf(project, key, path);
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const withPdf = cited.filter((k) => pdfOf.has(k)).length;
  const numbers = state?.numbers ?? {};
  /** Not for author–year citations: those have no numbers */
  const compileFirst = !!state?.numbers && cited.length > 0 && !cited.some((k) => numbers[k]);

  return (
    <>
      <div className="pane-title">
        {lead}
        <span className="pane-file">Citations</span>
        <span className="grow" />
        {progress ? (
          <button className="pane-btn" onClick={() => stop.current?.abort()} title="Stop; what's been checked stays">
            <span className="spinner" /> {progress.done}/{progress.total} · Stop
          </button>
        ) : (
          <button
            className="pane-btn accent"
            onClick={() => void check(todo)}
            disabled={!state || !!reading || !todo.length}
            title={
              reading
                ? 'The PDFs are being read first'
                : todo.length
                  ? `Have the AI compare the citing sentences with ${count(todo.length, 'cited paper')} (one request each). The model is chosen in AI settings.`
                  : 'Everything is checked. A sentence you change can be checked again.'
            }
          >
            <Icon name="ai" size={14} /> {todo.length || !places.length ? `Check ${count(todo.length, 'source')}` : 'All checked'}
          </button>
        )}
        <button className="pane-btn icon-only" onClick={() => addPdfs(null)} disabled={!folder} title={`Add PDFs of cited papers to ${folder?.path ?? 'the folder'}; each finds its reference by title or DOI`} aria-label="Add PDFs">
          <Icon name="fileplus" size={15} />
        </button>
        <input
          ref={picker}
          type="file"
          accept=".pdf,application/pdf"
          multiple
          hidden
          onChange={async (e) => {
            const chosen = [...(e.target.files ?? [])];
            const key = addFor.current;
            e.target.value = '';
            if (!chosen.length || !folder) return;
            try {
              const paths = await onAddPdfs(folder.path, key ? chosen.slice(0, 1) : chosen);
              if (key && paths[0]) await choose(key, paths[0]);
            } catch (err) {
              setError(`Couldn't add the PDF: ${(err as Error).message}`);
            }
          }}
        />
      </div>
      <div className="check-bar">
        <div className="check-filters" role="group" aria-label="Show">
          {(
            [
              ['all', 'All', places.length],
              ['problems', 'To look at', problems.length],
              ['unchecked', 'Not checked', unchecked.length],
              ['claims', 'Needs a citation', state?.claims ? openClaims.length : ''],
            ] as const
          ).map(([f, label, n]) => (
            <button key={f} className={filter === f ? 'on' : ''} aria-pressed={filter === f} onClick={() => setFilter(f)}>
              {label} <span>{n}</span>
            </button>
          ))}
        </div>
        <div className="muted">
          {reading ? (
            `Reading the PDFs… ${reading.done}/${reading.total}`
          ) : (
            folder &&
            cited.length > 0 && (
              <>
                {folder.exists ? `${withPdf} of ${count(cited.length, 'source')} ${withPdf === 1 ? 'has' : 'have'} a PDF in ${folder.path}/` : `Put the cited papers’ PDFs in ${folder.path}/ (made when you add one). Without them, abstracts are used.`}{' '}
                {finding ? (
                  <button className="link" onClick={() => findStop.current?.abort()} title="Stop; the PDFs found so far are kept">
                    Looking for free PDFs… {finding.done}/{finding.total} · Stop
                  </button>
                ) : (
                  missing.length > 0 && (
                    <button className="link" onClick={() => void findPdfs(missing)} title="Looks for free, legal copies on arXiv and in open-access archives. Only titles, DOIs and arXiv numbers are sent.">
                      Find the {missing.length === cited.length ? '' : 'other '}{missing.length}
                    </button>
                  )
                )}
              </>
            )
          )}
        </div>
        {foundNote && <div className="muted">{foundNote}</div>}
        {compileFirst && <div className="muted">Compile to see the references’ numbers.</div>}
      </div>
      {error && <div className="check-error">{error}</div>}
      <TranslateArea className="check-list" areaRef={list}>
        {filter === 'claims' && (
          <>
            <div className="check-claims">
              {claiming ? (
                <>
                  <span className="spinner" /> Reading the text…
                  <button className="link" onClick={() => claimStop.current?.abort()}>
                    Stop
                  </button>
                </>
              ) : (
                <>
                  <span className="muted">{state?.claims ? (openClaims.length ? 'A reviewer may ask for a source here.' : 'No statement without a source was found.') : 'Finds statements that need a source and have none.'}</span>
                  <button className="link" onClick={() => void findClaims()} disabled={!state} title="Have the AI read the whole text (one request)">
                    {state?.claims ? 'Look again' : 'Look for them'}
                  </button>
                </>
              )}
            </div>
            {openClaims.map(({ sentence, reason, place }) => {
              const on = isOpen(place);
              const search = searches.get(searchId(place, null));
              return (
                <div
                  key={id(place)}
                  className={`check-card${on ? ' open' : ''}${active === id(place) ? ' active' : ''}`}
                  onClick={(e) => onCard(e, place)}
                >
                  {cardHead(place)}
                  <div className="check-sentence" title={translateTitle}>{readable(sentence)}</div>
                  <div className="check-source v-partly">
                    <div className="check-reason">{reason}</div>
                    <div className="check-actions" onClick={(e) => e.stopPropagation()}>
                      {!search && (
                        <button className="link" onClick={() => (setPicked(id(place)), lookFor(place, null, null))} title="Have the AI look for papers that say this, and read them. Nothing changes until you choose one.">
                          Find a source
                        </button>
                      )}
                      <button className="link" onClick={() => void setFine(sentence, true)}>
                        Needs none
                      </button>
                    </div>
                    {search && <SourceSearch search={search} replaces={null} onUse={(c, beside) => useFound(place, null, c, beside)} onStop={() => stopSearch(searchId(place, null))} onClose={() => forget(searchId(place, null))} />}
                  </div>
                </div>
              );
            })}
            {fineClaims.length > 0 && (
              <details className="check-claims-fine">
                <summary>{count(fineClaims.length, 'sentence')} you said {fineClaims.length === 1 ? 'needs' : 'need'} none</summary>
                {fineClaims.map((c) => (
                  <div key={c.sentence} className="muted">
                    {readable(c.sentence)}{' '}
                    <button className="link" onClick={() => void setFine(c.sentence, false)}>
                      Put back
                    </button>
                  </div>
                ))}
              </details>
            )}
          </>
        )}
        {filter !== 'claims' && !places.length && <p className="notes-empty">No citations in {main} yet.</p>}
        {filter !== 'claims' && places.length > 0 && !shown.length && <p className="notes-empty">{filter === 'problems' ? 'Nothing to look at.' : 'Every citation is checked.'}</p>}
        {filter !== 'claims' && shown.map((p) => {
          const on = isOpen(p);
          return (
            <div
              key={id(p)}
              data-place={id(p)}
              className={`check-card${on ? ' open' : ''}${active === id(p) ? ' active' : ''}`}
              onClick={(e) => onCard(e, p)}
            >
              {cardHead(p)}
              <div className="check-sentence" title={translateTitle}>{readable(p.sentence, (keys) => citeLabel(keys, numbers))}</div>
              {p.keys.map((key) => (
                <Source
                  key={key}
                  number={numbers[key]}
                  name={shortName(key, entries.get(key))}
                  entry={entries.get(key)}
                  open={arrows.get(sourceId(p, key)) ?? on}
                  closed={arrows.get(sourceId(p, key)) === false}
                  onToggle={() => setArrows((m) => new Map(m).set(sourceId(p, key), !(m.get(sourceId(p, key)) ?? on)))}
                  result={resultOf(p, key)}
                  busy={running.has(key)}
                  failed={failed.get(key)}
                  pdf={pdfOf.get(key) ?? null}
                  chosen={state?.chosen[key]}
                  pdfs={state?.pdfs ?? []}
                  reading={!state || !!reading}
                  canCheck={!progress && !reading && !!state}
                  onCheck={() => void check([key], true, p)}
                  onShow={(path, start) => onShowSource(path, start)}
                  onShowInBib={onShowInBib}
                  onChoose={(path) => void choose(key, path)}
                  onAdd={() => addPdfs(key)}
                  notFree={notFree.has(key) && !pdfOf.has(key)}
                  search={searches.get(searchId(p, key))}
                  onSearch={(now) => lookFor(p, key, now)}
                  onStopSearch={() => stopSearch(searchId(p, key))}
                  onCloseSearch={() => forget(searchId(p, key))}
                  onUse={(c, beside) => useFound(p, key, c, beside)}
                />
              ))}
            </div>
          );
        })}
      </TranslateArea>
    </>
  );
}

let clicked = 0;
/**
 * A click on text that isn't for selecting it, to translate or copy. When a double-click translates
 * a word, the first click waits for the second: acting at once would move the word away.
 */
function onSingleClick(e: React.MouseEvent<HTMLElement>, translate: boolean, act: () => void) {
  const el = e.currentTarget;
  window.clearTimeout(clicked);
  if (e.altKey || e.detail > 1 || selectionIn(el)) return;
  if (translate) clicked = window.setTimeout(() => !selectionIn(el) && act(), 250);
  else act();
}

/** Opens and closes a sentence or a source */
function Arrow({ open, what, onToggle }: { open: boolean; what: string; onToggle: () => void }) {
  return (
    <button
      className="check-arrow"
      aria-expanded={open}
      aria-label={`${open ? 'Close' : 'Open'} this ${what}`}
      title={`${open ? 'Close' : 'Open'} this ${what}`}
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
    >
      <Icon name={open ? 'chevron' : 'chevronRight'} size={15} />
    </button>
  );
}

function Source({ number, name, entry, open, closed, onToggle, result, busy, failed, pdf, chosen, pdfs, reading, canCheck, onCheck, onShow, onShowInBib, onChoose, onAdd, notFree, search, onSearch, onStopSearch, onCloseSearch, onUse }: {
  /** Its number in the PDF's reference list */
  number: string | undefined;
  name: string;
  entry: CitedEntry | undefined;
  /** Everything about it shows; else only what is wrong with it */
  open: boolean;
  /** Closed with its own arrow: only its name and verdict show */
  closed: boolean;
  onToggle: () => void;
  result: { source: SourceResult; item: CitationResult; old: boolean } | null;
  busy: boolean;
  failed: string | undefined;
  pdf: string | null;
  chosen: string | null | undefined;
  pdfs: SourcePdf[];
  /** The PDFs are still being read: which source has one isn't known yet */
  reading: boolean;
  canCheck: boolean;
  onCheck: () => void;
  onShow: (path: string, start: PdfStart) => void;
  onShowInBib: (entry: CiteEntry) => void;
  onChoose: (path: string | null | undefined) => void;
  onAdd: () => void;
  /** Looked for, and there's no free copy */
  notFree: boolean;
  /** The search for a better source, while there is one */
  search: Search | undefined;
  onSearch: (now: { title: string; reason: string }) => void;
  onStopSearch: () => void;
  onCloseSearch: () => void;
  onUse: (c: ReadCandidate, beside: boolean) => Promise<void>;
}) {
  const translate = usePdfTranslate();
  if (!entry) {
    return (
      <div className="check-source v-contradicts">
        <div className="check-head">
          <b>
            {number && <span className="check-number">[{number}]</span>} {name}
          </b>
          <span className="check-verdict">Not in the .bib file</span>
        </div>
      </div>
    );
  }
  const item = result?.item;
  const scanned = !!pdf && (pdfs.find((p) => p.path === pdf)?.chars ?? MIN_TEXT) < MIN_TEXT;
  const more = !!item && !closed && (open || item.verdict !== 'supports');
  const from = result?.source.pdf ?? null;
  return (
    <div className={`check-source${item ? ` v-${item.verdict}` : ''}${result?.old ? ' old' : ''}`}>
      <div className="check-head" title={entry.title}>
        <b>
          {number && <span className="check-number">[{number}]</span>} {name}
        </b>
        <span className="check-basis" title={pdf ?? 'No PDF of it in the folder: its abstract is used'}>
          {result ? (result.source.basis === 'pdf' ? 'PDF' : 'Abstract only') : pdf && !scanned ? 'PDF' : reading ? '' : 'No PDF'}
        </span>
        <span className="check-verdict">
          {busy ? (
            <>
              <span className="spinner" /> Checking…
            </>
          ) : item ? (
            `${VERDICT[item.verdict].mark} ${VERDICT[item.verdict].label}`
          ) : (
            'Not checked'
          )}
        </span>
        <Arrow open={open} what="source" onToggle={onToggle} />
      </div>
      {open && <div className="check-title">{entry.title}</div>}
      {more && <div className="check-reason">{item.reason}</div>}
      {more && item.quote && (
        <blockquote
          className={from ? 'link' : ''}
          title={from ? 'Show it in the PDF' : 'From the abstract'}
          onClick={(e) => {
            if (!from) return;
            e.stopPropagation();
            onSingleClick(e, translate, () => onShow(from, { page: item.page, text: item.page ? item.quote : '' }));
          }}
        >
          {item.quote}
          <span className="check-page">{item.page ? `p. ${item.page}` : 'abstract'}</span>
        </blockquote>
      )}
      {open && result?.source.partial && <div className="muted">It’s long: {result.source.partial.read} of its {result.source.partial.pages} pages were read, those closest to your sentences.</div>}
      {result?.old && !reading && !closed && <div className="check-old">{pdf && !scanned ? 'Its PDF has been added or changed since: check it again.' : 'The PDF it was checked against isn’t there any more.'}</div>}
      {failed && !busy && !closed && <div className="check-old">{failed}</div>}
      {open && scanned && <div className="check-old">This PDF has no text in it (scanned pages), so the abstract is used.</div>}
      {open && notFree && (
        <div className="check-old" onClick={(e) => e.stopPropagation()}>
          No free copy was found.{' '}
          {entry.doi && (
            <a href={`https://doi.org/${encodeURI(entry.doi)}`} target="_blank" rel="noreferrer">
              Publisher’s page ↗
            </a>
          )}
        </div>
      )}
      {open && (
        <div className="check-actions" onClick={(e) => e.stopPropagation()}>
          <button className="link" onClick={onCheck} disabled={!canCheck || busy}>
            {item ? 'Check again' : 'Check'}
          </button>
          {pdf && (
            <button className="link" onClick={() => onShow(pdf, { page: null, text: '' })}>
              Open PDF
            </button>
          )}
          <button className="link" onClick={() => onShowInBib(entry)}>
            Reference
          </button>
          {!search && (
            <button className="link" onClick={() => onSearch({ title: entry.title, reason: item?.reason ?? '' })} title="Have the AI look for papers that say what this sentence says, and read them. Nothing changes until you choose one.">
              {item && item.verdict !== 'supports' ? 'Find a better source' : 'Find another source'}
            </button>
          )}
          <select
            aria-label={`PDF of ${name}`}
            title="Which PDF is this paper?"
            value={chosen === undefined ? '' : (chosen ?? '-')}
            onChange={(e) => {
              const v = e.target.value;
              if (v === '+') onAdd();
              else onChoose(v === '' ? undefined : v === '-' ? null : v);
            }}
          >
            <option value="">{chosen === undefined && pdf ? fileName(pdf) : chosen === undefined ? 'No PDF found' : 'Find its PDF by itself'}</option>
            <option value="+">Add its PDF…</option>
            <option value="-">None of these</option>
            {pdfs.map((p) => (
              <option key={p.path} value={p.path}>
                {fileName(p.path)}
              </option>
            ))}
          </select>
        </div>
      )}
      {open && search && <SourceSearch search={search} replaces={name} onUse={onUse} onStop={onStopSearch} onClose={onCloseSearch} />}
    </div>
  );
}

const fileName = (path: string) => path.slice(path.lastIndexOf('/') + 1);
