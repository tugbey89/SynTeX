import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { asciiFold, formatEntry, locateBib, parseBib, setFields, type BibEntry } from '../../shared/bibtex.ts';
import { bibFilesOf, checkBibliography, removeEntries, type BibIssue } from '../../shared/bibCheck.ts';
import { citations, lineAt } from '../../shared/latexText.ts';
import { merge3 } from '../../shared/merge.ts';
import { anchorAt, locateAnchor, noteThreads, type NewNoteEvent, type NoteEvent } from '../../shared/notes.ts';
import { paragraphAround, type PdfPassage } from '../../shared/pdfPassage.ts';
import { documentFiles, type DocFile } from '../../shared/project.ts';
import { tableAt } from '../../shared/table.ts';
import { addCite, citePlaces, replaceCite, sentencePlaces, type CitePlace } from '../../shared/citeCheck.ts';
import { countDocument } from '../../shared/wordCount.ts';
import {
  ChangedOnDisk,
  api,
  type AgentInfo,
  type AiProvider,
  type AiRoute,
  type AiSlot,
  type AiSource,
  type CompileResult,
  type Diagnostic,
  type FileEntry,
  type FixEdit,
  type Peer,
  type ProjectInfo,
  type RewriteAction,
  type SyncStatus,
  type UpdateStatus,
} from './api';
import { ProjectMenu } from './components/ProjectMenu';
import { GoogleDialog } from './components/GoogleDialog';
import { AiSettingsDialog, FixDialog } from './components/AiDialogs';
import { AssistDialog, actionLabel } from './components/AssistDialog';
import { askProject, dropChat, onAssistFinished, renameChat, rewriteText, sendToAgent, useAssistRunning } from './lib/assistChat';
import { BibCheckDialog } from './components/BibCheckDialog';
import { CitationPanel, type CitedEntry } from './components/CitationPanel';
import { ChangesDialog } from './components/ChangesDialog';
import { ConvertDialog } from './components/ConvertDialog';
import { passageOf, type PdfAsk, type PdfSelection } from './components/PdfAsk';
import { NotesPanel, type NoteDraft, type PlacedNote } from './components/NotesPanel';
import { NumbersDialog } from './components/NumbersDialog';
import { PaperpalDialog } from './components/PaperpalDialog';
import { ResponseDialog } from './components/ResponseDialog';
import { SearchPanel } from './components/SearchPanel';
import { SubmissionDialog } from './components/SubmissionDialog';
import { TableDialog } from './components/TableDialog';
import { ConfirmDialog, PromptDialog } from './components/Dialog';
import { ContextMenu, type MenuEntry } from './components/ContextMenu';
import { Icon } from './components/Icon';
import { Wordmark } from './components/Wordmark';
import { FormulaDialog, lastFormulaMode } from './components/FormulaDialog';
import { parseFormula } from './lib/formula';
import { ThemeButton } from './components/ThemeMenu';
import { DoiDialog } from './components/DoiDialog';
import { HistoryDialog } from './components/HistoryDialog';
import { desktop } from './desktop';
import { TerminalPanel, isTerminalShortcut, type AgentRequest } from './components/TerminalPanel';
import { chatAgent, chosenEffort, currentAgent, loadAgentSettings, saveAgentSettings, type AgentSettings } from './components/AgentMenu';
import { Editor, applyLineEditsToText, type EditorHandle, type TextSelection } from './components/Editor';
import { FilePreview } from './components/FilePreview';
import { FileTree } from './components/FileTree';
import { Outline } from './components/Outline';
import { buildOutline, type OutlineItem } from './lib/outline';
import { LogPanel } from './components/LogPanel';
import { NewProjectDialog } from './components/NewProjectDialog';
import { ProjectsDialog } from './components/ProjectsDialog';
import { UpdateDialog } from './components/UpdateDialog';
import { PdfViewer, type PdfStart, type PdfViewerHandle } from './components/PdfViewer';
import { toCiteEntry, type CiteEntry } from './lib/bibDisplay';
import { extractLabels, type CompletionData } from './lib/completions';
import { latexImage } from './lib/pastedImage';
import { SPELL_LANGUAGES, canChooseLanguages, isProse, loadSpelling, recheckSpelling, saveSpelling, type SpellSettings } from './lib/spelling';
import { IS_MAC, keys } from './lib/platform';

const AUTO_COMPILE_DELAY = 1500;
/** In a project synced with Google Drive, typing is saved after this pause. */
const AUTO_SAVE_DELAY = 1500;
/** Co-authors' cursor line is sent at most this often. */
const PRESENCE_DELAY = 2000;
const EMPTY_NOTES: { id: string; from: number; to: number; active: boolean }[] = [];

type PaneView = 'tex' | 'both' | 'pdf';
/** The columns next to the file list; their order and widths are the user's */
type Pane = 'tex' | 'cites' | 'pdf';
const PANES: Pane[] = ['tex', 'cites', 'pdf'];
const PANE_NAMES: Record<Pane, string> = { tex: 'source', cites: 'citations', pdf: 'PDF' };
/** Narrower than this a column isn't of use */
const MIN_PANE = 200;
const NO_PLACES: CitePlace[] = [];

function loadPanes(): { order: Pane[]; sizes: Record<Pane, number> } {
  // Before there were three columns only the source's share was kept, in percent
  const split = Number(localStorage.getItem('syntex.split')) || 50;
  const panes = { order: PANES, sizes: { tex: split, cites: 35, pdf: 100 - split } };
  try {
    const p = JSON.parse(localStorage.getItem('syntex.panes') ?? '{}') as Partial<typeof panes>;
    if (Array.isArray(p.order) && p.order.length === PANES.length && PANES.every((x) => p.order!.includes(x))) panes.order = p.order;
    for (const x of PANES) if (Number(p.sizes?.[x]) > 0) panes.sizes[x] = Number(p.sizes![x]);
  } catch {
    /* damaged: the usual layout */
  }
  return panes;
}
/** Where a sentence of the text stands now; the nearest one when it's there more than once */
const sameSentence = (doc: DocFile, place: CitePlace) =>
  sentencePlaces([doc])
    .filter((p) => p.sentence === place.sentence)
    .sort((a, b) => Math.abs(a.from - place.from) - Math.abs(b.from - place.from))[0];
const paneColumns = (shown: Pane[], sizes: Record<Pane, number>) => shown.map((p) => `minmax(0, ${sizes[p]}fr)`).join(' 6px ');

/** The view switch in the top bar: the source alone, both side by side, or the PDF alone */
const VIEWS: [PaneView, string, string][] = [
  ['tex', 'TeX', 'Show only the source'],
  ['both', 'Both', 'Show the source and the PDF side by side'],
  ['pdf', 'PDF', 'Show only the PDF'],
];

/** SHA-1 of a text, hex: lets a save say which text it expects on disk. */
async function sha1(text: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** "AY" for "Ayşe Yılmaz", "M" for "mehmet@…" */
const initials = (name: string) =>
  name
    .split(/[\s@._-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toLocaleUpperCase())
    .join('') || '?';

/** What "Answer the referees" writes: a document, but not a part of the paper */
const RESPONSE_LETTER = /(?:^|\/)response-to-reviewers(?:-\d+)?\.tex$/i;
/** A .tex file that compiles on its own: \documentclass outside a comment */
function isDocument(text: string): boolean {
  return /^(?:[^%\n\\]|\\.)*\\documentclass\b/m.test(text);
}

function ago(t: number | null | undefined): string {
  if (!t) return '';
  const s = Math.round((Date.now() - t) / 1000);
  return s < 5 ? 'just now' : s < 60 ? `${s} s ago` : `${Math.round(s / 60)} min ago`;
}
const FIGURE_EXT = /\.(png|jpe?g|gif|svg|pdf|eps)$/i;

/** Makes an uploaded file name safe for LaTeX: "Şekil 1.PNG" → "sekil-1.png". */
function safeFileName(name: string): string {
  const dot = name.lastIndexOf('.');
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot).toLowerCase() : '';
  const clean = asciiFold(base)
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return (clean || 'file') + ext;
}

/** A function with a fixed identity that always calls the newest version of `fn` (for memoised components). */
function useStable<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const ref = useRef(fn);
  ref.current = fn;
  return useCallback((...args: A) => ref.current(...args), []);
}

export function App() {
  const [tectonic, setTectonic] = useState<string | null | undefined>(undefined);
  const [templates, setTemplates] = useState<{ id: string; label: string }[]>([]);
  const [projects, setProjects] = useState<ProjectInfo[]>([]);
  const [project, setProject] = useState<string | null>(null);
  /**
   * The open project, for async work started earlier: a reply for another project (the user
   * switched meanwhile) must not land in this one's buffers, file list or log.
   */
  const currentProject = useRef(project);
  currentProject.current = project;
  const [files, setFiles] = useState<FileEntry[]>([]);
  /** All folders, empty ones too */
  const [folders, setFolders] = useState<string[]>([]);
  /** The project's folder on disk */
  const [projectPath, setProjectPath] = useState<string | null>(null);
  const [main, setMain] = useState<string | null>(null);
  /** File selected in the file tree (text or image). */
  const [selected, setSelected] = useState<string | null>(null);
  /** Text file shown in the editor; unchanged when an image is selected. */
  // Identity (project/path) and content are kept together, so they can never disagree while switching projects.
  const [editorDoc, setEditorDoc] = useState<{ id: string; path: string; content: string } | null>(null);
  const editorPath = editorDoc?.path ?? null;
  const [dirty, setDirty] = useState<Set<string>>(new Set());
  const [result, setResult] = useState<CompileResult | null>(null);
  const [compiling, setCompiling] = useState(false);
  const [pdfVersion, setPdfVersion] = useState(0);
  /** The .tex file whose PDF is shown on the right (and saved by "Save PDF"): the last one compiled */
  const [pdfFile, setPdfFile] = useState<string | null>(null);
  /** The .tex file of the last compile, whose diagnostics the log shows */
  const compiledFile = useRef<string | null>(null);
  const [fileVersion, setFileVersion] = useState(0);
  const [reveal, setReveal] = useState<{ line: number; nonce: number; from?: number; to?: number } | null>(null);
  /** On: compiles while typing, after changes made outside, and on opening a paper that changed. Off: only when asked. */
  const [autoCompile, setAutoCompile] = useState(() => localStorage.getItem('syntex.auto') === '1');
  const autoCompileRef = useRef(autoCompile);
  autoCompileRef.current = autoCompile;
  const [message, setMessage] = useState<string | null>(null);
  /** A button shown in the banner while it still shows the message it was made for */
  const [messageAction, setMessageAction] = useState<{ for: string; label: string; run: () => void } | null>(null);
  const [dialog, setDialog] = useState<ReactNode>(null);
  const [pendingInsert, setPendingInsert] = useState<{ path: string; text: string; block: boolean } | null>(null);
  const [panes, setPanesState] = useState(loadPanes);
  const setPanes = (p: typeof panes) => {
    setPanesState(p);
    localStorage.setItem('syntex.panes', JSON.stringify(p));
  };
  /** Which of the source and the PDF are shown */
  const [view, setViewState] = useState<PaneView>(() => {
    const v = localStorage.getItem('syntex.view');
    return v === 'tex' || v === 'pdf' ? v : 'both';
  });
  const setView = useCallback((v: PaneView) => {
    setViewState(v);
    localStorage.setItem('syntex.view', v);
  }, []);
  /** The citations column: at first shown where there's room for three columns */
  const [citesOn, setCitesOn] = useState(() => (localStorage.getItem('syntex.citations') ?? (window.innerWidth >= 1400 ? '1' : '0')) === '1');
  const showCites = useCallback((on: boolean) => {
    setCitesOn(on);
    localStorage.setItem('syntex.citations', on ? '1' : '0');
  }, []);
  /** Once shown it stays, so that hiding the column doesn't end a check */
  const citesUsed = useRef(false);
  if (citesOn) citesUsed.current = true;
  const shownPanes = panes.order.filter((p) => (p === 'cites' ? citesOn : view === 'both' || view === p));
  /** A cited paper's PDF shown in place of the project's own */
  const [sourcePdf, setSourcePdf] = useState<{ path: string; start: PdfStart } | null>(null);
  /** Going to a spot on the side that's hidden shows both sides again. */
  const showSide = useCallback((side: 'tex' | 'pdf') => {
    setViewState((v) => (v === 'both' || v === side ? v : 'both'));
    if (side === 'pdf') setSourcePdf(null);
  }, []);
  /** closed: no shell; hidden: the shell keeps running behind the scenes */
  const [terminal, setTerminal] = useState<'closed' | 'open' | 'hidden'>('closed');
  const toggleTerminal = useCallback(() => setTerminal((t) => (t === 'open' ? 'hidden' : 'open')), []);
  const [filesHidden, setFilesHidden] = useState(() => localStorage.getItem('syntex.filesHidden') === '1');
  const toggleFiles = useCallback(
    () =>
      setFilesHidden((h) => {
        localStorage.setItem('syntex.filesHidden', h ? '0' : '1');
        return !h;
      }),
    [],
  );
  const [agentRequest, setAgentRequest] = useState<AgentRequest | null>(null);
  const [agents, setAgents] = useState<AgentInfo[] | null>(null);
  const [agentSettings, setAgentSettings] = useState<AgentSettings>(loadAgentSettings);
  const changeAgentSettings = useCallback((s: AgentSettings) => {
    setAgentSettings(s);
    saveAgentSettings(s);
  }, []);
  const [hideComments, setHideComments] = useState(() => localStorage.getItem('syntex.hideComments') === '1');
  const [aiSource, setAiSource] = useState<Record<AiProvider, AiSource> | null | undefined>(undefined);
  /** What each AI option runs on (an API model or an agent on this computer) */
  const [aiRoutes, setAiRoutes] = useState<Record<AiSlot, AiRoute> | null>(null);
  const fixRoute = aiRoutes?.fix ?? null;
  /** An API key is set, or an option runs on an installed agent (which needs no key) */
  const aiConnected =
    (!!aiSource && Object.values(aiSource).some(Boolean)) ||
    (!!aiRoutes && Object.values(aiRoutes).some((r) => r.via === 'agent' && !!agents?.some((a) => a.id === r.agent && a.installed)));
  /** The AI assistant can do something: AI is connected, or an agent it can talk to is installed */
  const assistReady = aiConnected || !!chatAgent(agents, agentSettings);
  /** Google Drive sync of the open project (null until known) */
  const [sync, setSync] = useState<SyncStatus | null>(null);
  const driveLinked = !!sync?.linked;
  const driveLinkedRef = useRef(false);
  driveLinkedRef.current = driveLinked;

  // Edited texts live here; not state, to avoid a re-render on every keystroke.
  const buffers = useRef(new Map<string, string>());
  /** Text known to be on disk (read or written by SynTeX), to tell other programs' changes apart */
  const onDisk = useRef(new Map<string, string>());
  /** Texts being written now: seen on disk before the save is finished, they aren't another program's */
  const writing = useRef(new Map<string, string>());
  /** Modification times from the last file listing */
  const mtimes = useRef(new Map<string, number>());
  const bibCache = useRef(new Map<string, { text: string; entries: BibEntry[] }>());
  const editor = useRef<EditorHandle>(null);
  const pdfViewer = useRef<PdfViewerHandle>(null);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const lastTex = useRef<string | null>(null);
  const autoTimer = useRef<number | undefined>(undefined);
  const saveTimer = useRef<number | undefined>(undefined);
  /** Bumped when texts in `buffers` change, so the outline is built again */
  const [textsVersion, setTextsVersion] = useState(0);
  const outlineTimer = useRef<number | undefined>(undefined);
  const textsChanged = useCallback((delay = 0) => {
    clearTimeout(outlineTimer.current);
    outlineTimer.current = window.setTimeout(() => setTextsVersion((v) => v + 1), delay);
  }, []);


  const docId = useCallback((path: string) => `${project}/${path}`, [project]);
  const closeDialog = useCallback(() => setDialog(null), []);
  const markClean = (paths: string[]) =>
    setDirty((d) => {
      if (!paths.some((p) => d.has(p))) return d;
      const n = new Set(d);
      paths.forEach((p) => n.delete(p));
      return n;
    });

  useEffect(() => {
    api
      .status()
      .then((s) => {
        setTectonic(s.tectonic);
        setTemplates(s.templates);
      })
      .catch(() => setTectonic(null));
    api
      .projects()
      .then((list) => {
        setProjects(list);
        const last = localStorage.getItem('syntex.project');
        setProject(list.some((p) => p.name === last) ? last : (list[0]?.name ?? null));
      })
      .catch((e) => setMessage((e as Error).message));
  }, []);

  const compileOnce = useCallback(async (proj: string, mainFile: string) => {
    if (proj !== currentProject.current) return; // asked for a project that's no longer open
    try {
      const r = await api.compile(proj, mainFile);
      if (proj !== currentProject.current) return;
      compiledFile.current = mainFile;
      setResult(r);
      if (r.syncWarning) setMessage(r.syncWarning);
      if (r.pdf) {
        setPdfFile(mainFile);
        setPdfVersion((v) => v + 1);
      }
    } catch (e) {
      if (proj === currentProject.current) setMessage((e as Error).message);
    }
  }, []);

  /**
   * One compile at a time. Requests made while one runs are merged into a single compile of the
   * newest request once it ends, so pauses in typing with auto-compile don't pile up compiles.
   */
  const compileQueue = useRef<{ busy: boolean; next: { proj: string; main: string; done: Promise<void>; resolve: () => void } | null }>({
    busy: false,
    next: null,
  });
  const compileNow = useCallback(
    (proj: string, mainFile: string): Promise<void> => {
      const q = compileQueue.current;
      if (q.busy) {
        if (!q.next) {
          let resolve!: () => void;
          const done = new Promise<void>((r) => (resolve = r));
          q.next = { proj, main: mainFile, done, resolve };
        } else Object.assign(q.next, { proj, main: mainFile });
        return q.next.done;
      }
      q.busy = true;
      setCompiling(true);
      return (async () => {
        try {
          await compileOnce(proj, mainFile);
        } finally {
          // Runs the merged request, if any, and lets the first caller go on meanwhile.
          void (async () => {
            for (let job = q.next; job; job = q.next) {
              q.next = null;
              await compileOnce(job.proj, job.main);
              job.resolve();
            }
            q.busy = false;
            setCompiling(false);
          })();
        }
      })();
    },
    [compileOnce],
  );

  const refreshFiles = useCallback(async (proj: string) => {
    const r = await api.files(proj);
    if (proj !== currentProject.current) return r; // another project was opened meanwhile
    // A text that changed on disk meanwhile keeps its earlier time (and a new one gets none), so the
    // next check for outside changes still loads it.
    const known = mtimes.current;
    const next = new Map<string, number>();
    for (const f of r.files) {
      if (f.type === 'binary') next.set(f.path, f.mtime);
      else if (known.has(f.path)) next.set(f.path, known.get(f.path)!);
    }
    mtimes.current = next;
    setFiles(r.files);
    setFolders(r.folders ?? []);
    setProjectPath(r.dir ?? null);
    setMain(r.main);
    return r;
  }, []);

  /** Counts the files opened: of two opened quickly one after another, the last one is shown */
  const opened = useRef(0);
  const openFile = useCallback(async (proj: string, f: FileEntry) => {
    const n = ++opened.current;
    setSelected(f.path);
    if (f.type === 'binary') return;
    let text = buffers.current.get(f.path);
    if (text === undefined) {
      try {
        text = await api.read(proj, f.path);
      } catch (e) {
        if (proj === currentProject.current) setMessage(`Couldn't open ${f.path}: ${(e as Error).message}`);
        return;
      }
      if (proj !== currentProject.current) return;
      // Loaded (and maybe changed) by something else while this read was on its way
      const loaded = buffers.current.get(f.path);
      if (loaded !== undefined) text = loaded;
      else {
        buffers.current.set(f.path, text);
        onDisk.current.set(f.path, text);
      }
      if (n !== opened.current) return;
    }
    if (f.path.endsWith('.tex')) lastTex.current = f.path;
    setEditorDoc({ id: `${proj}/${f.path}`, path: f.path, content: text });
  }, []);

  // On project change: reset all state (including when last project is removed), then load text files and show the last PDF.
  useEffect(() => {
    clearTimeout(autoTimer.current);
    clearTimeout(saveTimer.current);
    clearTimeout(presence.current.timer);
    presence.current = { file: null, line: null, sent: '' };
    buffers.current.clear();
    onDisk.current.clear();
    mtimes.current.clear();
    bibCache.current.clear();
    writing.current.clear();
    lastTex.current = null;
    const openedBefore = opened.current;
    setDirty(new Set());
    setResult(null);
    setPdfVersion(0);
    setPdfFile(null);
    compiledFile.current = null;
    setSelected(null);
    setEditorDoc(null);
    setPendingInsert(null);
    setAgentRequest(null);
    setSourcePdf(null);
    setMessage(null);
    setMessageAction(null);
    if (!project) {
      setFiles([]);
      setFolders([]);
      setProjectPath(null);
      setMain(null);
      return;
    }
    localStorage.setItem('syntex.project', project);
    api.markOpened(project).catch(() => {});
    let cancelled = false;
    (async () => {
      const { files, main } = await refreshFiles(project);
      if (cancelled) return;
      if (main) {
        setPdfFile(main);
        // Show the last build's PDF. Only with Auto on is it compiled again, and only if something
        // changed since. That's done from disk while the editor loads; it doesn't need the buffers.
        fetch(api.pdfUrl(project, main, 0), { method: 'HEAD' })
          .then((r) => {
            if (cancelled) return;
            if (r.ok) setPdfVersion((v) => (v === 0 ? 1 : v));
            const built = r.ok ? Date.parse(r.headers.get('Last-Modified') ?? '') || 0 : 0;
            // The header has whole seconds
            const changed = files.some((f) => Math.floor(f.mtime / 1000) * 1000 > built);
            if (autoCompileRef.current && changed) void compileNow(project, main);
          })
          .catch(() => {});
      }
      await Promise.all(
        files
          .filter((f) => f.type === 'text' && f.size < 2_000_000)
          .map(async (f) => {
            const text = await api.read(project, f.path).catch(() => null);
            // Switched to another project meanwhile: its buffers were cleared, keep them clean.
            // Opened by the user meanwhile: it's loaded, and may have been typed in already.
            if (cancelled || text === null || buffers.current.has(f.path)) return;
            buffers.current.set(f.path, text);
            onDisk.current.set(f.path, text);
            mtimes.current.set(f.path, f.mtime);
          }),
      );
      if (!cancelled) textsChanged();
      const first = files.find((f) => f.path === main) ?? files.find((f) => f.type === 'text');
      // Unless the user has opened one already
      if (first && !cancelled && opened.current === openedBefore) await openFile(project, first);
    })().catch((e) => !cancelled && setMessage((e as Error).message));
    return () => {
      cancelled = true;
    };
  }, [project, openFile, compileNow, refreshFiles, textsChanged]);

  /** Set below: reloads files changed on disk (merging them into unsaved edits in a Drive project). */
  const syncFromDiskRef = useRef<() => Promise<void>>(async () => {});
  /** Set below: opens the search in all files */
  const openSearchRef = useRef<() => void>(() => {});

  /** Saves run one after another, so two saves of a file never race. */
  const saving = useRef<Promise<unknown>>(Promise.resolve());
  const serializeWrite = useCallback(<T,>(fn: () => Promise<T>): Promise<T> => {
    const next = saving.current.then(fn, fn);
    saving.current = next.catch(() => {});
    return next;
  }, []);

  /**
   * Writes a file and remembers its text as what's on disk. In a project synced with Google Drive
   * the save only overwrites the text the editor last saw; if sync wrote a newer one meanwhile,
   * that's merged into the editor first and the merged text is saved.
   */
  const writeFile = useCallback(async (proj: string, path: string, text: string) => {
    const key = `${proj}/${path}`;
    const known = onDisk.current.get(path);
    writing.current.set(key, text);
    try {
      if (driveLinkedRef.current && known !== undefined) {
        try {
          await api.write(proj, path, text, await sha1(known));
        } catch (e) {
          if (!(e instanceof ChangedOnDisk)) throw e;
          await syncFromDiskRef.current();
          if (proj !== currentProject.current) return;
          text = buffers.current.get(path) ?? text;
          writing.current.set(key, text);
          await api.write(proj, path, text, await sha1(onDisk.current.get(path) ?? ''));
        }
      } else {
        await api.write(proj, path, text);
      }
      if (proj === currentProject.current) onDisk.current.set(path, text);
    } finally {
      if (writing.current.get(key) === text) writing.current.delete(key);
    }
  }, []);

  /** Saves all unsaved files; throws on error. */
  const saveAll = useCallback(async () => {
    if (!project) return;
    return serializeWrite(async () => {
      // A file without a loaded text has nothing to save (never an empty file over the one on disk).
      const toSave = [...dirtyRef.current].filter((p) => buffers.current.has(p));
      if (project !== currentProject.current) return; // the texts in memory are another project's by now
      // Text typed while saving stays dirty: only files whose buffer is what was saved are marked clean.
      const texts = new Map(toSave.map((p) => [p, buffers.current.get(p)!]));
      await Promise.all(toSave.map((p) => writeFile(project, p, texts.get(p)!)));
      if (project !== currentProject.current) return;
      markClean(toSave.filter((p) => buffers.current.get(p) === onDisk.current.get(p)));
    });
  }, [project, writeFile, serializeWrite]);

  /**
   * What Compile builds: the .tex file being edited when it's a document of its own (it has
   * \documentclass), so its PDF is shown without making it the main file; else the main file.
   */
  const compileTarget = useCallback((): string | null => {
    const tex = lastTex.current;
    if (tex && tex !== main && isDocument(buffers.current.get(tex) ?? '')) return tex;
    return main;
  }, [main]);

  /** Ctrl+S, and auto-compile. Without a .tex file to compile it still saves. */
  const saveAndCompile = useCallback(async () => {
    if (!project) return;
    clearTimeout(autoTimer.current);
    try {
      await saveAll();
    } catch (e) {
      setMessage(`Couldn't save: ${(e as Error).message}`);
      return;
    }
    const target = compileTarget();
    if (target) await compileNow(project, target);
  }, [project, compileTarget, compileNow, saveAll]);

  /** Turning Auto on compiles at once, so the PDF is up to date from then on. */
  const toggleAuto = (on: boolean) => {
    setAutoCompile(on);
    localStorage.setItem('syntex.auto', on ? '1' : '0');
    if (on) return void saveAndCompile();
    clearTimeout(autoTimer.current);
    // The compile called off would also have saved the text for the co-authors
    if (driveLinked) saveAll().catch((e) => setMessage(`Couldn't save: ${(e as Error).message}`));
  };

  const toggleComments = useCallback((hide: boolean) => {
    localStorage.setItem('syntex.hideComments', hide ? '1' : '0');
    setHideComments(hide);
  }, []);

  /** File history: earlier versions of the open file, compared with the current text, can be restored. */
  const openHistory = useCallback(() => {
    if (!project || !editorPath) return;
    const path = editorPath;
    setDialog(
      <HistoryDialog
        project={project}
        path={path}
        current={() => buffers.current.get(path) ?? ''}
        onRestore={async (text) => {
          // Keep the text being replaced, then restore through the editor so Ctrl+Z undoes it.
          await serializeWrite(async () => {
            if (project !== currentProject.current) return;
            const now = buffers.current.get(path);
            if (now !== undefined) await api.saveVersion(project, path, now, 'restore');
            editor.current?.setText(docId(path), text);
            buffers.current.set(path, text);
            await writeFile(project, path, text);
            markClean([path]);
          });
          const target = compileTarget();
          if (target) compileNow(project, target);
        }}
        onClose={closeDialog}
      />,
    );
  }, [project, compileTarget, editorPath, docId, closeDialog, compileNow, writeFile, serializeWrite]);

  const onChange = useCallback(
    (text: string) => {
      if (!editorPath) return;
      buffers.current.set(editorPath, text);
      textsChanged(400);
      // Back to the saved text (undone with Ctrl+Z): nothing is left to save, so closing doesn't ask.
      // (Decided on the state itself: `dirtyRef` is behind when two changes come before a render.)
      if (text === onDisk.current.get(editorPath)) markClean([editorPath]);
      else setDirty((d) => (d.has(editorPath) ? d : new Set(d).add(editorPath)));
      if (autoCompile) {
        clearTimeout(autoTimer.current);
        autoTimer.current = window.setTimeout(saveAndCompile, AUTO_COMPILE_DELAY);
      } else if (driveLinked) {
        // Synced with Google Drive: save after a pause in typing, so co-authors get the change.
        clearTimeout(saveTimer.current);
        saveTimer.current = window.setTimeout(() => {
          saveAll().catch((e) => setMessage(`Couldn't save: ${(e as Error).message}`));
        }, AUTO_SAVE_DELAY);
      }
    },
    [editorPath, autoCompile, saveAndCompile, driveLinked, saveAll, textsChanged],
  );

  /** Entries of every .bib file, each file parsed again only when its text changed. */
  const getBibData = useCallback((): CompletionData['bib'] => {
    const bib: CompletionData['bib'] = [];
    for (const [path, text] of buffers.current) {
      if (!path.endsWith('.bib')) continue;
      let cached = bibCache.current.get(path);
      if (!cached || cached.text !== text) {
        cached = { text, entries: parseBib(text) };
        bibCache.current.set(path, cached);
      }
      cached.entries.forEach((entry) => bib.push({ file: path, entry }));
    }
    return bib;
  }, []);

  const getCompletionData = useCallback((): CompletionData => {
    const labels: CompletionData['labels'] = [];
    for (const [path, text] of buffers.current) {
      if (path.endsWith('.tex')) extractLabels(text).forEach((label) => labels.push({ label, file: path }));
    }
    return { bib: getBibData(), labels };
  }, [getBibData]);

  /** A citation's .bib entry, for the popup over the PDF's citations (no need to collect labels). */
  const lookupCite = useCallback(
    (key: string): CiteEntry | null => {
      const hit = getBibData().find((b) => b.entry.key === key);
      return hit ? toCiteEntry(hit.file, hit.entry) : null;
    },
    [getBibData],
  );

  /** Opens the .bib file at an entry. */
  const showInBib = useCallback(
    async (entry: CiteEntry) => {
      if (!project) return;
      const f = files.find((x) => x.path === entry.file);
      if (!f) return;
      const text = buffers.current.get(f.path) ?? '';
      const esc = entry.key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const at = text.search(new RegExp(`@\\w+\\s*[{(]\\s*${esc}\\s*,`));
      if (f.path !== editorPath || selected !== f.path) await openFile(project, f);
      setReveal({ line: at < 0 ? 1 : text.slice(0, at).split('\n').length, nonce: Date.now() });
    },
    [project, files, editorPath, selected, openFile],
  );

  /** Inserts text at the cursor in the last opened .tex file (or the main file). */
  /** `block`: the text goes on lines of its own (a figure environment), not into the sentence at the cursor */
  const insertIntoTex = useCallback(
    (text: string, block = false) => {
      const target = lastTex.current ?? main;
      if (!project || !target) return;
      const f = files.find((x) => x.path === target);
      if (!f) return;
      if (editorPath === target && selected === target) editor.current?.insert(text, block);
      else {
        setPendingInsert({ path: target, text, block });
        openFile(project, f);
      }
    },
    [project, main, files, editorPath, selected, openFile],
  );

  // Apply the pending insertion once the document is loaded in the editor.
  useEffect(() => {
    if (pendingInsert && editorPath === pendingInsert.path && selected === pendingInsert.path) {
      editor.current?.insert(pendingInsert.text, pendingInsert.block);
      setPendingInsert(null);
    }
  }, [pendingInsert, editorPath, selected]);

  // --- File operations ---------------------------------------------------

  /** `folder`: start the path in this folder (the folder row's ＋). */
  const newFile = (folder?: string) => {
    if (!project) return;
    setDialog(
      <PromptDialog
        title="New file"
        label="File path"
        initial={folder ? `${folder}/` : ''}
        placeholder="sections/introduction.tex"
        hint="Include a folder to create it there (e.g. sections/method.tex). Without an extension, .tex is added. Include it in the main file with \input{sections/method}."
        confirmLabel="Create"
        onClose={closeDialog}
        onSubmit={async (value) => {
          const path = /\.[a-z]+$/i.test(value) ? value : `${value}.tex`;
          await api.createFile(project, path);
          buffers.current.set(path, '');
          onDisk.current.set(path, '');
          const r = await refreshFiles(project);
          const f = r.files.find((x) => x.path === path);
          if (f) await openFile(project, f);
          closeDialog();
        }}
      />,
    );
  };

  const newFolder = (parent?: string) => {
    if (!project) return;
    setDialog(
      <PromptDialog
        title="New folder"
        label="Folder path"
        initial={parent ? `${parent}/` : ''}
        placeholder="sections"
        hint="Use / for a folder inside another (e.g. figures/si). Add files to it with the folder's ＋ button, or by uploading."
        confirmLabel="Create"
        onClose={closeDialog}
        onSubmit={async (value) => {
          const path = value.replace(/\/+$/, '');
          await api.createFolder(project, path);
          await refreshFiles(project);
          closeDialog();
        }}
      />,
    );
  };

  const doUpload = async (proj: string, list: { file: File; path: string }[]) => {
    for (const { file, path } of list) await api.upload(proj, path, file);
    if (proj !== currentProject.current) return; // another project was opened meanwhile
    const r = await refreshFiles(proj);
    setFileVersion((v) => v + 1);
    // Update overwritten text files in the editor too
    for (const { path } of list) {
      const f = r.files.find((x) => x.path === path);
      if (f?.type !== 'text') continue;
      const text = await api.read(proj, path);
      if (proj !== currentProject.current) return;
      buffers.current.set(path, text);
      onDisk.current.set(path, text);
      editor.current?.setText(`${proj}/${path}`, text);
      markClean([path]);
    }
    if (list.length === 1) {
      const f = r.files.find((x) => x.path === list[0].path);
      if (f) await openFile(proj, f);
    }
    setMessage(`${list.length === 1 ? '1 file' : `${list.length} files`} uploaded${list.length === 1 ? `: ${list[0].path}` : ''}`);
  };

  /** Into `folder` when given; otherwise figures go to figures/ and the rest to the top. */
  const upload = (picked: File[], folder?: string) => {
    if (!project) return;
    const list = picked.map((file) => {
      const name = safeFileName(file.name);
      return { file, path: folder ? `${folder}/${name}` : FIGURE_EXT.test(name) ? `figures/${name}` : name };
    });
    const conflicts = list.filter((x) => files.some((f) => f.path === x.path)).map((x) => x.path);
    const go = () => doUpload(project, list).catch((e) => setMessage(`Upload failed: ${(e as Error).message}`));
    if (!conflicts.length) return void go();
    setDialog(
      <ConfirmDialog
        title="Replace existing files?"
        message={
          <>
            These files already exist in the project: <b>{conflicts.join(', ')}</b>. They'll be replaced with the new ones.
          </>
        }
        confirmLabel="Replace"
        onClose={closeDialog}
        onConfirm={async () => {
          closeDialog();
          await go();
        }}
      />,
    );
  };

  /** Files at `path`, or inside it when it's a folder. */
  const filesUnder = (path: string) => files.filter((f) => f.path === path || f.path.startsWith(`${path}/`));

  /** After `from` (a file or folder) moved to `to`: open documents, unsaved text and editor state follow it. */
  const afterMove = async (proj: string, from: string, to: string, affected: FileEntry[]) => {
    if (proj !== currentProject.current) return; // another project was opened meanwhile
    const moved = (p: string) => (p === from ? to : p.startsWith(`${from}/`) ? to + p.slice(from.length) : null);
    for (const map of [buffers.current, onDisk.current]) {
      for (const [p, text] of [...map]) {
        const np = moved(p);
        if (np === null) continue;
        map.delete(p);
        map.set(np, text);
      }
    }
    for (const f of affected) {
      editor.current?.forget(docId(f.path));
      bibCache.current.delete(f.path);
    }
    setDirty((d) => new Set([...d].map((p) => moved(p) ?? p)));
    if (lastTex.current) lastTex.current = moved(lastTex.current) ?? lastTex.current;
    const r = await refreshFiles(proj);
    const open = [editorPath, selected].map((p) => (p ? moved(p) : null)).find((p) => p !== null);
    const nf = open ? r.files.find((x) => x.path === open) : undefined;
    if (nf) await openFile(proj, nf);
  };

  /** After files were deleted: forget their documents, and open the main file if one of them was open. */
  const afterRemove = async (proj: string, removed: FileEntry[]) => {
    if (proj !== currentProject.current) return; // another project was opened meanwhile
    const paths = removed.map((f) => f.path);
    for (const p of paths) {
      buffers.current.delete(p);
      onDisk.current.delete(p);
      bibCache.current.delete(p);
      editor.current?.forget(docId(p));
    }
    markClean(paths);
    if (lastTex.current && paths.includes(lastTex.current)) lastTex.current = null;
    const r = await refreshFiles(proj);
    if ((editorPath && paths.includes(editorPath)) || (selected && paths.includes(selected))) {
      const next = r.files.find((x) => x.path === r.main) ?? r.files.find((x) => x.type === 'text');
      if (next) await openFile(proj, next);
      else {
        setSelected(null);
        setEditorDoc(null);
      }
    }
  };

  /** Moves or renames a file or folder. */
  const movePath = async (from: string, to: string) => {
    if (!project) return;
    to = to.trim().replace(/\/+$/, '');
    if (!to || to === from) return;
    const affected = filesUnder(from);
    await api.rename(project, from, to);
    await afterMove(project, from, to, affected);
  };

  /** Drag and drop in the tree: into `folder` ('' = the top of the project). */
  const moveInto = (path: string, folder: string) => {
    const name = path.slice(path.lastIndexOf('/') + 1);
    const to = folder ? `${folder}/${name}` : name;
    if (to === path) return;
    movePath(path, to)
      .then(() => setMessage(`Moved to ${to}`))
      .catch((e) => setMessage(`Couldn't move ${path}: ${(e as Error).message}`));
  };

  const renamePath = (path: string, kind: 'file' | 'folder') => {
    if (!project) return;
    setDialog(
      <PromptDialog
        title={kind === 'folder' ? 'Rename / move folder' : 'Rename / move file'}
        label="New path"
        initial={path}
        hint="Change the folders in the path to move it, or drag it onto a folder in the list. \input and \includegraphics lines that use the old path aren't changed."
        confirmLabel="Save"
        onClose={closeDialog}
        onSubmit={async (to) => {
          await movePath(path, to);
          closeDialog();
        }}
      />,
    );
  };

  /** "intro.tex" → "intro-copy.tex", "figures" → "figures-copy" */
  const copyName = (path: string, kind: 'file' | 'folder') => {
    const slash = path.lastIndexOf('/');
    const dot = path.lastIndexOf('.');
    return kind === 'file' && dot > slash + 1 ? `${path.slice(0, dot)}-copy${path.slice(dot)}` : `${path}-copy`;
  };

  const duplicatePath = (path: string, kind: 'file' | 'folder') => {
    if (!project) return;
    setDialog(
      <PromptDialog
        title={kind === 'folder' ? 'Duplicate folder' : 'Duplicate file'}
        label="Path of the copy"
        initial={copyName(path, kind)}
        confirmLabel="Duplicate"
        onClose={closeDialog}
        onSubmit={async (to) => {
          to = to.replace(/\/+$/, '');
          // Unsaved text goes into the copy too.
          if (filesUnder(path).some((f) => dirtyRef.current.has(f.path))) await saveAll();
          await api.copy(project, path, to);
          const r = await refreshFiles(project);
          const nf = r.files.find((x) => x.path === to);
          if (nf) await openFile(project, nf);
          closeDialog();
        }}
      />,
    );
  };

  const deletePath = (path: string, kind: 'file' | 'folder') => {
    if (!project) return;
    const removed = filesUnder(path);
    const unsaved = removed.filter((f) => dirty.has(f.path));
    const go = async () => {
      if (kind === 'folder') await api.removeFolder(project, path);
      else await api.remove(project, path);
      await afterRemove(project, removed);
    };
    // An empty folder goes without asking: nothing is lost.
    if (kind === 'folder' && !removed.length) {
      go().catch((e) => setMessage((e as Error).message));
      return;
    }
    setDialog(
      <ConfirmDialog
        title={kind === 'folder' ? 'Delete folder?' : 'Delete file?'}
        message={
          <>
            <b>{path}</b>
            {kind === 'folder' && ` and the ${removed.length === 1 ? 'file' : `${removed.length} files`} in it`} will be
            removed from the project. Nothing is deleted permanently; it's moved to the project's <code>.syntex/trash</code>{' '}
            folder.
            {unsaved.length > 0 && <p className="form-error">Unsaved changes will be lost: {unsaved.map((f) => f.path).join(', ')}</p>}
          </>
        }
        confirmLabel="Delete"
        danger
        onClose={closeDialog}
        onConfirm={async () => {
          await go();
          closeDialog();
        }}
      />,
    );
  };

  const downloadFile = (path: string) => {
    if (!project) return;
    const a = document.createElement('a');
    a.href = api.downloadUrl(project, path);
    a.download = path.slice(path.lastIndexOf('/') + 1);
    a.click();
  };

  const copyPath = (path: string) => {
    navigator.clipboard
      .writeText(path)
      .then(() => setMessage(`Copied: ${path}`))
      .catch(() => setMessage(`Couldn't copy to the clipboard: ${path}`));
  };

  /** The LaTeX that uses a file: \input for .tex, a figure for images, \bibliography for .bib. */
  const referenceTo = (path: string): string | null => {
    const name = path.slice(path.lastIndexOf('/') + 1).replace(/\.[^.]+$/, '');
    if (path.endsWith('.tex')) return `\\input{${path.replace(/\.tex$/, '')}}\n`;
    if (path.endsWith('.bib')) return `\\bibliography{${path.replace(/\.bib$/, '')}}\n`;
    if (FIGURE_EXT.test(path)) {
      return `\\begin{figure}[htbp]\n\t\\centering\n\t\\includegraphics[width=\\linewidth]{${path}}\n\t\\caption{}\n\t\\label{fig:${name}}\n\\end{figure}\n`;
    }
    return null;
  };

  /** Show in the file manager (desktop app): the folder itself, or the folder a file is in. */
  const revealPath = (path: string, kind: 'file' | 'folder') => {
    if (!projectPath || !desktop?.showFolder) return;
    const folder = kind === 'folder' ? path : path.slice(0, Math.max(0, path.lastIndexOf('/')));
    const sepChar = projectPath.includes('\\') ? '\\' : '/';
    const full = folder ? `${projectPath}${sepChar}${folder.split('/').join(sepChar)}` : projectPath;
    void desktop.showFolder(full).then((ok) => {
      if (!ok) setMessage(`Couldn't open ${full}`);
    });
  };

  const setMainFile = async (f: FileEntry) => {
    if (!project) return;
    try {
      await api.setMain(project, f.path);
      const r = await refreshFiles(project);
      if (r.main) compileNow(project, r.main);
    } catch (e) {
      setMessage((e as Error).message);
    }
  };

  /** Saves unsaved changes before switching projects so nothing is lost. */
  const switchProject = async (name: string) => {
    clearTimeout(saveTimer.current);
    clearTimeout(autoTimer.current);
    if (project && dirtyRef.current.size) {
      // What's typed while saving is saved too
      const unsaved = () => [...dirtyRef.current].some((p) => buffers.current.has(p) && buffers.current.get(p) !== onDisk.current.get(p));
      try {
        for (let i = 0; i < 5 && unsaved(); i++) await saveAll();
      } catch (e) {
        setMessage(`Didn't switch projects because saving failed: ${(e as Error).message}`);
        return;
      }
    }
    setProject(name);
  };

  const newProject = () =>
    setDialog(
      <NewProjectDialog
        templates={templates}
        onClose={closeDialog}
        onCreate={async (name, template) => {
          await api.createProject(name, template);
          setProjects(await api.projects());
          await switchProject(name);
          closeDialog();
        }}
      />,
    );

  /** Adds a folder outside the projects folder to the project list, leaving it in place, and opens it. */
  const openFolder = async () => {
    const linkAndOpen = async (path: string) => {
      const { name } = await api.linkFolder(path);
      setProjects(await api.projects());
      await switchProject(name);
    };
    if (desktop) {
      const path = await desktop.pickFolder();
      if (path) await linkAndOpen(path).catch((e) => setMessage((e as Error).message));
      return;
    }
    setDialog(
      <PromptDialog
        title="Open folder"
        label="Full path of the folder"
        placeholder="/home/name/papers/new-paper"
        hint="The folder stays where it is; SynTeX only adds it to its list. Build output goes to a .syntex/ subfolder inside it."
        confirmLabel="Open"
        onSubmit={async (path) => {
          await linkAndOpen(path);
          closeDialog();
        }}
        onClose={closeDialog}
      />,
    );
  };
  const openFolderRef = useRef(openFolder);
  openFolderRef.current = openFolder;
  useEffect(() => desktop?.onOpenFolder(() => openFolderRef.current()), []);

  const current = projects.find((p) => p.name === project);

  // The dialog outlives this render: it calls the latest versions.
  const switchProjectRef = useRef(switchProject);
  switchProjectRef.current = switchProject;

  /** The project selector lists the most recently opened first. */
  const projectsByRecent = useMemo(
    () => [...projects].sort((a, b) => (b.opened ?? 0) - (a.opened ?? 0) || a.name.localeCompare(b.name)),
    [projects],
  );

  const openProjects = () =>
    setDialog(
      <ProjectsDialog
        current={project}
        update={update}
        saveCurrent={() => saveAllRef.current()}
        onOpen={(name) => switchProjectRef.current(name)}
        onNew={newProject}
        onOpenFolder={openFolder}
        onOpenShared={openGoogle}
        onCheckUpdates={() => openUpdates(true)}
        onChanged={(list, change) => {
          setProjects(list);
          if (change?.renamed) {
            renameChat(change.renamed[0], change.renamed[1]);
            if (change.renamed[0] === currentProject.current) setProject(change.renamed[1]);
          }
          if (change?.removed) {
            dropChat(change.removed);
            if (change.removed === currentProject.current) {
              setDirty(new Set());
              const next = [...list].filter((p) => !p.missing).sort((a, b) => (b.opened ?? 0) - (a.opened ?? 0))[0];
              setProject(next?.name ?? null);
            }
          }
        }}
        onClose={closeDialog}
      />,
    );

  const openConvert = () => {
    if (!project || !main) return;
    setDialog(
      <ConvertDialog
        project={project}
        main={main}
        images={files.filter((f) => /\.(png|jpe?g|pdf)$/i.test(f.path)).map((f) => f.path)}
        files={files.map((f) => f.path)}
        beforeAnalyse={saveAll}
        onOpenFile={async (path, asMain) => {
          closeDialog();
          try {
            if (asMain) await api.setMain(project, path);
            const r = await refreshFiles(project);
            const f = r.files.find((x) => x.path === path);
            if (f) await openFile(project, f);
            if (asMain && r.main) compileNow(project, r.main);
          } catch (e) {
            setMessage((e as Error).message);
          }
        }}
        onReplaced={async () => {
          await syncFromDisk();
          compileNow(project, main);
        }}
        onOpenAiSettings={openAiSettings}
        onClose={closeDialog}
        onOpenProject={async (name) => {
          closeDialog();
          setProjects(await api.projects());
          await switchProject(name);
        }}
      />,
    );
  };

  /** Adds an entry to a .bib file, which is made when it isn't there. */
  const addToBib = async (bibPath: string, bibtex: string) => {
    if (!project) return;
    // The file may have changed on disk, or not be loaded (it's new, or large): the entry is
    // added to its current text, never written over it.
    await serializeWrite(async () => {
      await syncFromDiskRef.current();
      if (project !== currentProject.current) return;
      let old = buffers.current.get(bibPath);
      if (old === undefined) {
        const exists = (await api.files(project)).files.some((f) => f.path === bibPath);
        old = exists ? await api.read(project, bibPath) : '';
        if (exists) onDisk.current.set(bibPath, old);
      }
      const text = `${old.trimEnd() ? `${old.trimEnd()}\n\n` : ''}${bibtex.replace(/\r\n?/g, '\n')}\n`;
      buffers.current.set(bibPath, text);
      editor.current?.setText(docId(bibPath), text);
      await writeFile(project, bibPath, text);
      markClean([bibPath]);
    });
    if (project !== currentProject.current) return;
    if (!files.some((f) => f.path === bibPath)) await refreshFiles(project);
  };

  const addFromDoi = () => {
    if (!project) return;
    const bibFiles = files.filter((f) => f.path.endsWith('.bib')).map((f) => f.path);
    setDialog(
      <DoiDialog
        bibFiles={bibFiles}
        entries={getBibData()}
        canCite={!!(lastTex.current ?? main)}
        onClose={closeDialog}
        onCite={(key) => insertIntoTex(`\\cite{${key}}`)}
        onAdd={async (bibPath, bibtex, key, cite) => {
          await addToBib(bibPath, bibtex);
          if (project !== currentProject.current) return;
          if (cite) insertIntoTex(`\\cite{${key}}`);
          setMessage(`Added "${key}" to ${bibPath}.`);
        }}
      />,
    );
  };

  // --- Keyboard, leaving the page, drag and drop ---------------------------

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        saveAndCompile();
      }
      if (isTerminalShortcut(e)) {
        e.preventDefault();
        toggleTerminal();
      }
      // Ctrl+B (⌘B on a Mac, where Ctrl+B moves the cursor) shows or hides the files column; not inside the terminal.
      if ((IS_MAC ? e.metaKey : e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'b' && !(e.target as Element | null)?.closest?.('.terminal-panel')) {
        e.preventDefault();
        toggleFiles();
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        openSearchRef.current();
      }
      // On desktop Ctrl+O comes from the menu; in the browser it's caught here.
      if (!desktop && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        openFolderRef.current();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [saveAndCompile, toggleTerminal, toggleFiles]);

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (dirtyRef.current.size > 0) e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, []);

  // --- Changes made outside the editor (terminal, coding agents) -------------

  /** Files changed on disk since the last check, waiting to be compiled once the changes settle */
  const changedOutside = useRef(false);

  /** Shared in-flight promise so concurrent callers (polling, 409 retry, convert, agent) coalesce. */
  const syncInFlight = useRef<Promise<void> | null>(null);

  /**
   * Reloads text files that another program changed. Files with unsaved edits aren't touched;
   * the user is told instead, so neither version is lost silently.
   */
  const syncFromDisk = useCallback(async () => {
    if (!project) return;
    if (syncInFlight.current) return syncInFlight.current;
    const run = (async () => {
      const r = await api.files(project).catch(() => null);
      // Another project was opened meanwhile: this listing and its texts belong to the old one.
      if (!r || project !== currentProject.current) return;
      // Changed files, and new ones (their labels and references are offered too)
      const candidates = r.files.filter((f) => f.type === 'text' && f.size < 2_000_000 && mtimes.current.get(f.path) !== f.mtime);
      const listChanged = r.files.length !== mtimes.current.size || r.files.some((f) => !mtimes.current.has(f.path));
      let added = false;
      // Remove deleted paths and record binary mtimes now; text file mtimes update only after read succeeds.
      const listed = new Set(r.files.map((f) => f.path));
      for (const p of [...mtimes.current.keys()]) if (!listed.has(p)) mtimes.current.delete(p);
      for (const f of r.files) {
        if (f.type === 'binary' || f.size >= 2_000_000) mtimes.current.set(f.path, f.mtime);
      }
      const reloaded: string[] = [];
      const conflicts: string[] = [];
      const merged: string[] = [];
      for (const f of candidates) {
        const before = onDisk.current.get(f.path);
        const text = await api.read(project, f.path).catch(() => null);
        if (project !== currentProject.current) return;
        if (text === null) continue; // leave mtime stale so the next check retries
        const old = onDisk.current.get(f.path);
        // Saved here while it was being read, so this may be the text from before the save: look again next time.
        if (old !== before) {
          mtimes.current.delete(f.path);
          continue;
        }
        mtimes.current.set(f.path, f.mtime);
        if (text === old || text === writing.current.get(`${project}/${f.path}`)) continue; // our own save
        onDisk.current.set(f.path, text);
        if (old === undefined && !buffers.current.has(f.path)) {
          buffers.current.set(f.path, text);
          added = true;
          continue;
        }
        if (text === buffers.current.get(f.path)) continue;
        bibCache.current.delete(f.path);
        if (dirtyRef.current.has(f.path)) {
          if (!driveLinkedRef.current || old === undefined) {
            conflicts.push(f.path);
            continue;
          }
          // A co-author's change arrived while this file has unsaved typing: merge both.
          const mineBefore = buffers.current.get(f.path) ?? '';
          let m = merge3(old, mineBefore, text);
          if (m.conflicts) {
            await api.saveVersion(project, f.path, text, 'conflict').catch(() => {});
            if (project !== currentProject.current) return;
            merged.push(f.path);
            // Re-merge if the user kept typing while saveVersion was in flight.
            const mineNow = buffers.current.get(f.path) ?? '';
            if (mineNow !== mineBefore) m = merge3(old, mineNow, text);
          }
          buffers.current.set(f.path, m.text);
          editor.current?.applyRemote(docId(f.path), m.text);
          continue;
        }
        buffers.current.set(f.path, text);
        if (driveLinkedRef.current) editor.current?.applyRemote(docId(f.path), text);
        else editor.current?.setText(docId(f.path), text);
        reloaded.push(f.path);
      }
      if (merged.length) {
        setMessage(
          `${merged.join(', ')}: a co-author changed the same text you were editing. Your text was kept; theirs is saved in the file's History as "sync conflict".`,
        );
      }
      if (reloaded.length) markClean(reloaded);
      if (reloaded.length || merged.length || added) textsChanged();
      if (listChanged) {
        setFiles(r.files);
        setMain(r.main);
      }
      // Folders made or removed outside SynTeX (keep the same array when nothing changed)
      const nextFolders = r.folders ?? [];
      setFolders((prev) => (prev.join('\n') === nextFolders.join('\n') ? prev : nextFolders));
      if (conflicts.length) {
        setMessage(
          `${conflicts.join(', ')} changed on disk, but you have unsaved changes to ${conflicts.length === 1 ? 'it' : 'them'} in the editor, so ${conflicts.length === 1 ? 'it was' : 'they were'} not reloaded. Saving keeps your version and overwrites the change on disk.`,
        );
      }
      // With Auto on, compile once the changes have settled (no new change at the next check).
      if (reloaded.length) changedOutside.current = autoCompile;
      else if (changedOutside.current && compileTarget()) {
        changedOutside.current = false;
        compileNow(project, compileTarget()!);
      }
    })().finally(() => {
      if (syncInFlight.current === run) syncInFlight.current = null;
    });
    syncInFlight.current = run;
    return run;
  }, [project, compileTarget, docId, compileNow, autoCompile, textsChanged]);
  syncFromDiskRef.current = syncFromDisk;

  // Files are added and edited outside SynTeX too (file manager, terminal, other editors), and in a
  // project synced with Google Drive co-authors' changes arrive: check regularly while the window
  // is visible, and when it comes back. More often while a terminal is open or Drive is syncing.
  useEffect(() => {
    if (!project) return;
    const check = () => {
      if (!document.hidden) void syncFromDisk();
    };
    const id = window.setInterval(check, driveLinked ? 1500 : terminal !== 'closed' ? 2000 : 3000);
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', check);
    return () => {
      window.clearInterval(id);
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, [terminal, project, syncFromDisk, driveLinked]);

  // --- Google Drive sync ---------------------------------------------------------

  /** Newest sync notice already shown */
  const lastNotice = useRef<number | null>(null);
  const lastSyncJson = useRef<string>('');

  const refreshSync = useCallback(async () => {
    if (!project) return;
    const s = await api.syncStatus(project).catch(() => null);
    if (!s || project !== currentProject.current) return;
    const serialized = JSON.stringify(s);
    if (serialized !== lastSyncJson.current) {
      lastSyncJson.current = serialized;
      setSync(s);
    }
    const notices = s.notices ?? [];
    const newest = notices.at(-1)?.id ?? 0;
    // Notices from before this project was opened aren't shown again.
    if (lastNotice.current === null) lastNotice.current = newest;
    const fresh = notices.filter((n) => n.id > lastNotice.current!);
    if (fresh.length) {
      lastNotice.current = newest;
      setMessage(fresh.map((n) => n.text).join(' '));
    }
  }, [project]);

  // Reset Drive sync state only when switching projects (never when driveLinked toggles).
  useEffect(() => {
    setSync(null);
    lastNotice.current = null;
    lastSyncJson.current = '';
    if (project) void refreshSync();
  }, [project, refreshSync]);

  // Adjust poll cadence when Drive link state changes without resetting sync state.
  useEffect(() => {
    if (!project) return;
    const id = window.setInterval(refreshSync, driveLinked ? 2000 : 15000);
    return () => window.clearInterval(id);
  }, [project, driveLinked, refreshSync]);

  /** Where this user is, for co-authors: sent when the file or line changes, at most every 2 s. */
  const presence = useRef<{ file: string | null; line: number | null; sent: string; timer?: number }>({ file: null, line: null, sent: '' });
  const sendPresence = useCallback(() => {
    const p = presence.current;
    if (!project || !driveLinkedRef.current || p.timer !== undefined) return;
    const proj = project;
    p.timer = window.setTimeout(() => {
      p.timer = undefined;
      if (proj !== currentProject.current) return;
      const key = `${p.file}:${p.line}`;
      if (key === p.sent) return;
      p.sent = key;
      api.setPresence(proj, p.file, p.line).catch(() => {});
    }, PRESENCE_DELAY);
  }, [project]);
  /** The heading the cursor is under. Kept as state, not the cursor's line, so moving the cursor only updates the window when it changes. */
  const [outlineCurrent, setOutlineCurrent] = useState<OutlineItem | null>(null);
  const cursorLine = useRef(1);
  const outlineRef = useRef<OutlineItem[]>([]);
  const markHeading = useCallback(() => {
    let found: OutlineItem | null = null;
    for (const item of outlineRef.current) if (item.file === editorPath && item.line <= cursorLine.current) found = item;
    setOutlineCurrent(found);
  }, [editorPath]);

  const onCursorLine = useCallback(
    (line: number) => {
      cursorLine.current = line;
      markHeading();
      presence.current.file = editorPath;
      presence.current.line = line;
      sendPresence();
    },
    [editorPath, sendPresence, markHeading],
  );

  const peers = sync?.presence ?? [];
  /** Opens the file a co-author is in, at their line */
  const goToPeer = (p: Peer) => {
    const f = files.find((x) => x.path === p.file);
    if (f && project) openFile(project, f).then(() => p.line && setReveal({ line: p.line, nonce: Date.now() }));
  };
  const peersKey = JSON.stringify(peers.map((p) => [p.id, p.file, p.line, p.name, p.color]));
  // Stable identities, so the editor and the file list only update when someone moved.
  const peersByFile = useMemo(() => {
    const m = new Map<string, Peer[]>();
    for (const p of peers) if (p.file) m.set(p.file, [...(m.get(p.file) ?? []), p]);
    return m;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [peersKey]);
  const editorPeers = useMemo(
    () => (peersByFile.get(editorPath ?? '') ?? []).filter((p) => p.line).map((p) => ({ line: p.line!, name: p.name, color: p.color })),
    [peersByFile, editorPath],
  );

  const openGoogle = () =>
    setDialog(
      <GoogleDialog
        project={project}
        sync={sync}
        onClose={closeDialog}
        onChanged={async (open) => {
          if (open) {
            setProjects(await api.projects());
            await switchProject(open);
          } else await refreshSync();
        }}
      />,
    );

  useEffect(() => {
    api.agents().then(setAgents).catch(() => setAgents([]));
  }, []);

  /** The chosen agent with its model and effort, for a terminal request */
  const agentFor = (id: string) => {
    const agent = agents?.find((a) => a.id === id);
    return { agent: id, model: agentSettings.model[id] || undefined, effort: (agent && chosenEffort(agent, agentSettings)) || undefined };
  };

  /** Starts the chosen agent on its own in a new shell (from the terminal's header). */
  const startAgent = async () => {
    const agent = currentAgent(agents, agentSettings);
    if (!agent?.installed) return;
    await saveAll().catch(() => {}); // the agent reads the files from disk
    setAgentRequest({ id: Date.now(), ...agentFor(agent.id) });
  };

  // --- AI -------------------------------------------------------------------

  const loadAiStatus = useCallback(() => {
    api
      .aiStatus()
      .then((s) => {
        setAiSource(s.providers);
        setAiRoutes(s.routes);
      })
      .catch(() => setAiSource(null));
  }, []);
  useEffect(loadAiStatus, [loadAiStatus]);

  // --- Updates ----------------------------------------------------------------

  const [update, setUpdate] = useState<UpdateStatus | null>(null);
  // Checks once at startup, a few seconds in so it doesn't slow down opening the project.
  useEffect(() => {
    const id = window.setTimeout(() => {
      api.updateStatus().then(setUpdate, () => {});
    }, 4000);
    return () => window.clearTimeout(id);
  }, []);

  const saveAllRef = useRef(saveAll);
  saveAllRef.current = saveAll;
  // The desktop app calls this before closing: a Drive-linked project saves as you type, so what
  // was typed in the last moment is saved too (and then sent to Drive), without asking.
  useEffect(() => {
    const w = window as Window & { syntexBeforeClose?: () => Promise<void> };
    w.syntexBeforeClose = async () => {
      if (driveLinkedRef.current && dirtyRef.current.size > 0) await saveAllRef.current();
    };
    return () => {
      delete w.syntexBeforeClose;
    };
  }, []);
  const openUpdates = useCallback(
    (recheck: boolean) =>
      setDialog(
        <UpdateDialog
          status={update}
          recheck={recheck}
          beforeUpdate={() => saveAllRef.current()}
          onStatus={setUpdate}
          onClose={closeDialog}
        />,
      ),
    [update, closeDialog],
  );
  const openUpdatesRef = useRef(openUpdates);
  openUpdatesRef.current = openUpdates;
  useEffect(() => desktop?.onCheckUpdates?.(() => openUpdatesRef.current(true)), []);

  const openAiSettings = useCallback(() => {
    setDialog(
      <AiSettingsDialog
        onChanged={setAiSource}
        onClose={() => {
          closeDialog();
          loadAiStatus();
        }}
      />,
    );
  }, [closeDialog, loadAiStatus]);

  /**
   * Without an argument fixes all errors and warnings of one file; with a diagnostic, only that
   * error or warning. Fix all takes the file of the first error, else the main file when it has
   * warnings (warnings without a file count as the main file's), else the first file with a warning.
   */
  const aiFix = (only?: Diagnostic) => {
    if (!project || !result) return;
    const textFiles = new Set(files.filter((f) => f.type === 'text').map((f) => f.path));
    const fileOf = (d: Diagnostic) => (d.file && textFiles.has(d.file) ? d.file : main);
    const errors = result.diagnostics.filter((d) => d.severity === 'error');
    const all = [...errors, ...result.diagnostics.filter((d) => d.severity === 'warning')];
    let target: string | null;
    if (only) target = fileOf(only);
    else {
      const firstError = errors.find((d) => d.file && textFiles.has(d.file));
      target = firstError ? firstError.file : all.some((d) => fileOf(d) === main) ? main : (all[0] && fileOf(all[0]));
    }
    if (!target) return;
    const content = buffers.current.get(target);
    if (content === undefined) return setMessage(`${target} isn't loaded in the editor, so it can't be fixed with AI.`);
    const diagnostics = only ? [only] : all.filter((d) => fileOf(d) === target).slice(0, 40);
    const otherFiles = only ? [] : [...new Set(all.map(fileOf).filter((f): f is string => !!f && f !== target))];
    setDialog(
      <FixDialog
        request={{ path: target, content, diagnostics, log: result.output }}
        otherFiles={otherFiles}
        onOpenSettings={openAiSettings}
        onClose={closeDialog}
        onApply={(path, edits) => applyFix(path, edits)}
      />,
    );
  };

  const applyFix = (path: string, edits: FixEdit[]): boolean => {
    if (!project) return false;
    const id = docId(path);
    const firstLine = Math.min(...edits.map((e) => e.startLine));
    if (path === editorPath && !previewing) {
      return editor.current?.applyLineEdits(id, edits) ?? false;
    }
    // File isn't open in the editor: update the text, then open the file
    const next = applyLineEditsToText(buffers.current.get(path) ?? '', edits);
    if (next === null) return false;
    buffers.current.set(path, next);
    editor.current?.setText(id, next);
    setDirty((d) => new Set(d).add(path));
    const f = files.find((x) => x.path === path);
    if (f) openFile(project, f).then(() => setReveal({ line: firstLine, nonce: Date.now() }));
    return true;
  };

  const selectedFile = files.find((f) => f.path === selected);
  const previewing = selectedFile?.type === 'binary';

  /**
   * The AI assistant. `writing`: it's about the text, so the paragraph at the cursor counts as
   * selected; `action` starts that quick edit at once.
   */
  const openAssist = useCallback(
    (opts?: { writing?: boolean; action?: Exclude<RewriteAction, 'custom'> }) => {
      if (!project) return;
      const found = previewing ? null : editor.current?.getSelection();
      const sel = found?.text.trim() ? found : null;
      if (sel && opts?.action) void rewriteText(project, opts.action, actionLabel(opts.action), sel);
      setDialog(
        <AssistDialog
          project={project}
          file={editorPath ?? undefined}
          main={main ?? undefined}
          selection={sel}
          useParagraph={opts?.writing || !!opts?.action}
          agents={agents ?? []}
          settings={agentSettings}
          onSettings={changeAgentSettings}
          beforeSend={saveAll}
          onFilesChanged={() => void syncFromDisk()}
          onReplace={(s: TextSelection, text: string) => editor.current?.replaceRange(s.docId, s.from, s.to, s.text, text) ?? false}
          onOpenSettings={openAiSettings}
          onClose={closeDialog}
        />,
      );
    },
    [openAiSettings, closeDialog, project, main, editorPath, previewing, saveAll, agents, agentSettings, changeAgentSettings, syncFromDisk],
  );
  const assist = useCallback(() => openAssist(), [openAssist]);
  const assistText = useCallback(() => openAssist({ writing: true }), [openAssist]);

  const assistWorking = useAssistRunning(project);
  useEffect(
    () =>
      onAssistFinished((proj, turn) => {
        if (proj !== currentProject.current) return;
        if (turn.kind === 'agent') void syncFromDisk();
        if (turn.status === 'stopped' && turn.kind !== 'agent') return;
        if (document.querySelector(`.ask-turns, .pdf-ask [data-turn="${turn.id}"]`)) return; // shown in the window, or on the PDF, already
        if (turn.kind !== 'agent') {
          const what = turn.kind === 'ask' ? 'The answer' : `“${turn.request}”`;
          setMessage(turn.status === 'error' ? `${what} failed. Open the AI assistant for details.` : `${what} is ready. Open the AI assistant to see it.`);
          return;
        }
        const n = turn.changes.length;
        const changed = n ? `${n} ${n === 1 ? 'file' : 'files'} changed` : 'no files changed';
        setMessage(
          turn.status === 'error'
            ? `${turn.agentName} stopped with an error (${changed}). Open the AI assistant for details.`
            : `${turn.agentName} has finished: ${changed}. Open the AI assistant to read its answer${n ? ', see the changes or undo them' : ''}.`,
        );
      }),
    [syncFromDisk],
  );

  /**
   * The formula editor: the formula at the cursor to edit; else the selected text as a new formula
   * (replacing it); else a new formula at the cursor.
   */
  const openFormula = useCallback(() => {
    const ed = editor.current;
    // A picture or PDF shown in place of the editor
    const previewNow = files.find((f) => f.path === selected)?.type === 'binary';
    if (!ed || !editorDoc || previewNow) {
      setMessage('Open a .tex file in the editor to write formulas.');
      return;
    }
    const math = ed.getMath();
    const sel = math ? null : ed.getSelection();
    const picked = sel && !sel.paragraph && sel.text.trim() ? sel : null;
    const start = math ? parseFormula(math) : { body: picked?.text.trim() ?? '', mode: lastFormulaMode(), label: '' };
    setDialog(
      <FormulaDialog
        start={start}
        editing={!!math}
        macros={ed.previewMacros()}
        onClose={closeDialog}
        onDone={(text, block) => {
          const ok = math
            ? ed.replaceRange(math.docId, math.from, math.to, math.source, text, block)
            : picked
              ? ed.replaceRange(picked.docId, picked.from, picked.to, picked.text, text, block)
              : (ed.insert(text, block), true);
          if (!ok) setMessage("The text changed in the meantime, so the formula couldn't be put back. Copy it with Copy LaTeX and paste it.");
          else closeDialog();
        }}
      />,
    );
  }, [closeDialog, editorDoc, files, selected]);

  /** Sends the selected text and an instruction to the chosen terminal agent (Claude Code, Gemini CLI …). */
  const askAgentAbout = (sel: TextSelection) => {
    const agent = currentAgent(agents, agentSettings);
    if (!project || !agent?.installed) return;
    const file = sel.docId.slice(project.length + 1);
    const where = sel.fromLine === sel.toLine ? `line ${sel.fromLine}` : `lines ${sel.fromLine}–${sel.toLine}`;
    setDialog(
      <PromptDialog
        title={`Ask ${agent.name}`}
        label={`What should it do with ${sel.paragraph ? 'this paragraph' : 'the selected text'} (${file}, ${where})?`}
        placeholder="e.g. turn this into a table; add citations for these claims; check the units"
        hint={`${agent.name} opens in the terminal below with the text and your request, edits ${file} itself, and SynTeX reloads it. You can keep talking to it there.`}
        confirmLabel="Send"
        onClose={closeDialog}
        onSubmit={async (instruction) => {
          await saveAll(); // the agent reads the files from disk
          setAgentRequest({
            id: Date.now(),
            ...agentFor(agent.id),
            task: { file, fromLine: sel.fromLine, toLine: sel.toLine, text: sel.text, instruction, main: main ?? undefined },
          });
          setTerminal('open');
          closeDialog();
        }}
      />,
    );
  };

  // --- Whole-paper tools ------------------------------------------------------

  /** The .tex files that are documents of their own, the main file first */
  const documents = () => {
    const all = files.filter((f) => f.path.endsWith('.tex') && !RESPONSE_LETTER.test(f.path) && isDocument(buffers.current.get(f.path) ?? '')).map((f) => f.path);
    const first = all.includes(main ?? '') ? main! : null;
    return first ? [first, ...all.filter((p) => p !== first)] : all;
  };
  const readBuffer = (path: string) => buffers.current.get(path);

  /** Opens a file at a line, or with a part of its text selected. */
  const goTo = async (path: string, at: { line?: number; from?: number; to?: number }) => {
    const f = files.find((x) => x.path === path);
    if (!project || !f) return;
    if (f.path !== editorPath || selected !== f.path) await openFile(project, f);
    showSide('tex');
    if (at.line || at.from !== undefined) setReveal({ line: at.line ?? 1, from: at.from, to: at.to, nonce: Date.now() });
  };
  const showFile = (full: string) => void desktop?.showFolder?.(full.slice(0, Math.max(full.lastIndexOf('/'), full.lastIndexOf('\\'))));

  const openSubmission = () => {
    const docs = documents();
    if (!project || !docs.length) return setMessage('There’s no document to pack yet (a .tex file with \\documentclass).');
    setDialog(
      <SubmissionDialog
        project={project}
        documents={docs}
        beforeCheck={saveAll}
        onGoTo={(file, line) => {
          closeDialog();
          void goTo(file, { line });
        }}
        onDone={async () => {
          await refreshFiles(project);
        }}
        onShow={desktop?.showFolder ? showFile : undefined}
        onClose={closeDialog}
      />,
    );
  };

  const openResponse = () => {
    const docs = documents();
    if (!project || !docs.length) return setMessage('There’s no paper yet (a .tex file with \\documentclass).');
    setDialog(
      <ResponseDialog
        project={project}
        documents={docs}
        aiReady={aiConnected}
        onSetUpAi={openAiSettings}
        beforeStart={saveAll}
        onGoTo={(file, line) => {
          closeDialog();
          void goTo(file, { line });
        }}
        onDone={async (r) => {
          closeDialog();
          const list = await refreshFiles(project);
          const f = list.files.find((x) => x.path === r.path);
          if (f) await openFile(project, f);
          showSide('tex');
          setMessage(`The letter is in ${r.path}.${r.problem ? ` It doesn’t compile yet: ${r.problem}` : r.plain ? ' The changed sentences are plain text in it, as your paper’s own commands didn’t work outside the paper.' : ''}`);
        }}
        onClose={closeDialog}
      />,
    );
  };

  const openNumbers = () => {
    const docs = documents();
    if (!project || !docs.length) return setMessage('There’s no document to check yet (a .tex file with \\documentclass).');
    if (!aiConnected) return openAiSettings();
    setDialog(
      <NumbersDialog
        project={project}
        documents={docs}
        beforeStart={saveAll}
        onGoTo={(p) => {
          closeDialog();
          // The text may have changed since: then its line is close enough
          const same = buffers.current.get(p.file)?.slice(p.from, p.to).replace(/\s+/g, ' ') === p.quote;
          void goTo(p.file, same ? { from: p.from, to: p.to } : { line: p.line });
        }}
        onClose={closeDialog}
      />,
    );
  };

  const openPaperpal = () => {
    const docs = documents();
    if (!project || !docs.length) return setMessage('There’s no document to check yet (a .tex file with \\documentclass).');
    setDialog(<PaperpalDialog project={project} documents={docs} beforeStart={saveAll} onClose={closeDialog} />);
  };

  const openChanges = () => {
    const docs = documents();
    if (!project || !docs.length) return setMessage('There’s no document to compare yet (a .tex file with \\documentclass).');
    setDialog(
      <ChangesDialog
        project={project}
        documents={docs}
        beforeStart={saveAll}
        onDone={async (r) => {
          closeDialog();
          const list = await refreshFiles(project);
          setFileVersion((v) => v + 1);
          const f = list.files.find((x) => x.path === r.path);
          if (f) await openFile(project, f);
          showSide('tex');
          const left = r.level === 'full' ? '' : r.level === 'additions' ? ' Deleted text couldn’t be shown in this document, so only the additions are marked.' : ' Deleted formulas are shown as [formula].';
          const text = `Marked changes saved as ${r.path}: about ${r.added} words added, ${r.deleted} deleted.${left}`;
          setMessage(text);
          if (desktop?.showFolder) setMessageAction({ for: text, label: 'Show in folder', run: () => showFile(r.full) });
        }}
        onClose={closeDialog}
      />,
    );
  };

  /**
   * Writes new texts to several files at once: the texts they replace stay in the files' History,
   * open files can also be undone in the editor. Returns the texts as they were.
   */
  const rewriteFiles = async (next: Map<string, string>): Promise<Map<string, string>> => {
    const before = new Map<string, string>();
    if (!project) return before;
    return serializeWrite(async () => {
      for (const [path, text] of next) {
        if (project !== currentProject.current) return before;
        const now = buffers.current.get(path);
        if (now === undefined || now === text) continue;
        await api.saveVersion(project, path, now, 'replace');
        if (project !== currentProject.current) return before;
        // Typed in meanwhile: that text isn't the one the change was made for
        if (buffers.current.get(path) !== now) throw new Error(`${path} changed in the meantime, so it was left as it is.`);
        before.set(path, now);
        editor.current?.setText(docId(path), text);
        buffers.current.set(path, text);
        bibCache.current.delete(path);
        await writeFile(project, path, text);
        markClean([path]);
      }
      textsChanged();
      return before;
    });
  };

  /** After a change to several files: what was done, with a way back. */
  const offerUndo = (text: string, before: Map<string, string>, after: Map<string, string>) => {
    const proj = project;
    setMessage(text);
    setMessageAction({
      for: text,
      label: 'Undo',
      run: () => {
        if (!proj || proj !== currentProject.current) return;
        const back = new Map([...before].filter(([path]) => buffers.current.get(path) === after.get(path)));
        const kept = before.size - back.size;
        rewriteFiles(back)
          .then(() => setMessage(kept ? `Undone, except in ${kept} ${kept === 1 ? 'file' : 'files'} changed since. Earlier texts are in the files’ History.` : 'Undone.'))
          .catch((e) => setMessage((e as Error).message));
      },
    });
  };

  const openBibCheck = () => {
    if (!project || !main) return;
    /** The main document, and the others that share its .bib files (an SI, say): what only they cite is in use too */
    const sources = () => {
      const all = [...buffers.current.keys()].filter((p) => p.endsWith('.bib'));
      const own = documentFiles(main, readBuffer);
      const bibs = bibFilesOf(main, own, all);
      const docs = new Map(own.map((d) => [d.path, d]));
      for (const other of documents()) {
        const theirs = documentFiles(other, readBuffer);
        if (theirs.some((d) => citations(d.masked).length) && bibFilesOf(other, theirs, all).some((b) => bibs.includes(b))) for (const d of theirs) docs.set(d.path, d);
      }
      return { docs: [...docs.values()], bibs };
    };
    const check = () => {
      const { docs, bibs } = sources();
      return checkBibliography(docs, bibs.map((path) => ({ path, text: buffers.current.get(path) ?? '' })));
    };
    setDialog(
      <BibCheckDialog
        check={check}
        onGoTo={(file, line) => {
          closeDialog();
          void goTo(file, { line });
        }}
        onRemove={async (issues: BibIssue[]) => {
          const next = new Map<string, string>();
          for (const path of new Set(issues.map((i) => i.file))) {
            const spans = issues.filter((i) => i.file === path && i.entry).map((i) => i.entry!);
            next.set(path, removeEntries(buffers.current.get(path) ?? '', spans));
          }
          const before = await rewriteFiles(next);
          offerUndo(`Removed ${issues.length} ${issues.length === 1 ? 'entry' : 'entries'} from ${[...next.keys()].join(', ')}.`, before, next);
        }}
        toLookUp={() => {
          const { docs, bibs } = sources();
          const cited = new Set(docs.flatMap((d) => citations(d.masked).map((c) => c.key)));
          const seen = new Set<string>();
          return bibs.flatMap((file) => {
            const text = buffers.current.get(file) ?? '';
            return locateBib(text).flatMap((e) => {
              if ((!cited.has(e.key) && !cited.has('*')) || seen.has(e.key)) return [];
              seen.add(e.key);
              const v = (...names: string[]) => names.map((n) => e.fields[n]?.value).find(Boolean) ?? '';
              const entry = { type: e.type, doi: v('doi'), eprint: v('eprint') || v('url'), title: v('title'), author: v('author'), year: v('year', 'date'), journal: v('journal', 'journaltitle', 'howpublished'), volume: v('volume'), pages: v('pages') };
              return [{ file, line: lineAt(text, e.from), key: e.key, entry }];
            });
          });
        }}
        onFix={async (at, issue) => {
          const published = issue.replaceWith ? parseBib((await api.doi(issue.replaceWith, [])).bibtex)[0] : null;
          const text = buffers.current.get(at.file) ?? '';
          const e = locateBib(text).find((x) => x.key === at.key);
          if (!e) throw new Error(`${at.key} isn’t in ${at.file} any more.`);
          let entry: string;
          if (published) {
            // What only the preprint had (its journal, note, address) goes; the rest of the user's entry stays
            const own = Object.fromEntries(Object.entries(e.fields).filter(([n]) => !/^(?:journal|journaltitle|howpublished|note|publisher|url|year|date|month|number|pages|volume|doi)$/.test(n)));
            entry = formatEntry({ type: published.type, key: e.key, fields: { ...published.fields, ...own } });
          } else entry = setFields(text.slice(e.from, e.to), issue.fields ?? {});
          const next = new Map([[at.file, text.slice(0, e.from) + entry + text.slice(e.to)]]);
          const before = await rewriteFiles(next);
          offerUndo(`Corrected ${at.key} in ${at.file}.`, before, next);
        }}
        onClose={closeDialog}
      />,
    );
  };

  // --- Table ---

  /** Loads a package in the main file, unless something in the project does. */
  const loads = (name: string) =>
    [...buffers.current].some(([path, text]) => /\.(tex|sty|cls)$/.test(path) && new RegExp(`^[^%\\n]*\\\\(?:usepackage|RequirePackage)\\s*(?:\\[[^\\]]*\\])?\\s*\\{[^}]*\\b${name}\\b`, 'm').test(text));
  const addPackage = (name: string) => {
    const text = main ? buffers.current.get(main) : undefined;
    if (!main || text === undefined || loads(name)) return;
    const begin = text.indexOf('\\begin{document}');
    const preamble = begin < 0 ? text : text.slice(0, begin);
    const last = [...preamble.matchAll(/^[ \t]*\\(?:usepackage|documentclass)\b.*$/gm)].filter((m) => (m[0].match(/\{/g)?.length ?? 0) === (m[0].match(/\}/g)?.length ?? 0)).at(-1);
    const at = last ? last.index + last[0].length : Math.max(0, begin);
    const next = `${text.slice(0, at)}${last ? '\n' : ''}\\usepackage{${name}}${last ? '' : '\n'}${text.slice(at)}`;
    editor.current?.setText(docId(main), next);
    buffers.current.set(main, next);
    setDirty((d) => new Set(d).add(main));
  };

  const openTable = () => {
    const doc = previewing ? null : editor.current?.getDocument();
    if (!doc || !editorPath?.endsWith('.tex')) return setMessage('Open a .tex file in the editor to insert a table.');
    const found = tableAt(doc.text, doc.pos);
    if (typeof found === 'string') return setMessage(found);
    const labels = new Set(getCompletionData().labels.map((l) => l.label));
    setDialog(
      <TableDialog
        start={found?.model ?? null}
        hasBooktabs={loads('booktabs')}
        labels={labels}
        onClose={closeDialog}
        onDone={(latex, needsBooktabs) => {
          if (found) {
            // The new lines keep the old table's indentation
            const indent = /[ \t]*$/.exec(doc.text.slice(0, found.from))![0];
            if (!editor.current?.replaceRange(doc.docId, found.from, found.to, found.source, latex.replace(/\n/g, `\n${indent}`))) {
              return setMessage('The text changed in the meantime, so the table couldn’t be put back. Copy it with Copy LaTeX and paste it.');
            }
          } else editor.current?.insert(latex, 'below');
          if (needsBooktabs) addPackage('booktabs');
          closeDialog();
        }}
      />,
    );
  };

  /** A picture pasted into the editor: saved in figures/ and shown at the cursor. */
  const pasteImage = useStable((picture: Blob) => {
    if (!project || !editorPath?.endsWith('.tex')) return setMessage('Open a .tex file to paste a picture into it.');
    const taken = new Set(files.map((f) => f.path.toLowerCase()));
    let n = 1;
    while (['png', 'jpg'].some((ext) => taken.has(`figures/figure-${n}.${ext}`))) n++;
    setDialog(
      <PromptDialog
        title="Paste picture"
        label="File name"
        initial={`figures/figure-${n}`}
        hint="The picture is saved in the project, and a figure with it goes in at the cursor. For graphs, a PDF or a picture exported at high resolution prints sharper than a screenshot."
        confirmLabel="Insert figure"
        onClose={closeDialog}
        onSubmit={async (name) => {
          const { blob, ext } = await latexImage(picture);
          const slash = name.lastIndexOf('/') + 1;
          const path = `${name.slice(0, slash)}${safeFileName(`${name.slice(slash).replace(/\.(png|jpe?g)$/i, '')}.${ext}`)}`;
          if (taken.has(path.toLowerCase())) throw new Error(`${path} exists already. Choose another name.`);
          await api.upload(project, path, blob);
          if (project !== currentProject.current) return;
          await refreshFiles(project);
          closeDialog();
          editor.current?.insert(referenceTo(path)!.replace(/\n+$/, ''), 'below');
        }}
      />,
    );
  });

  // --- Files column: files, search, notes ---

  const [sideView, setSideView] = useState<'files' | 'search' | 'notes'>('files');
  const [searchStart, setSearchStart] = useState<{ text: string; nonce: number } | null>(null);
  const openSearch = () => {
    const sel = previewing ? null : editor.current?.getSelection();
    setFilesHidden(false);
    setSideView('search');
    setSearchStart({ text: sel && !sel.paragraph && !sel.text.includes('\n') ? sel.text : '', nonce: Date.now() });
  };
  openSearchRef.current = openSearch;
  const searchTexts = useCallback(() => buffers.current, []);

  const [noteEvents, setNoteEvents] = useState<NoteEvent[]>([]);
  const [noteDraft, setNoteDraft] = useState<NoteDraft | null>(null);
  const [activeNote, setActiveNote] = useState<string | null>(null);
  const [author, setAuthor] = useState(() => localStorage.getItem('syntex.author') ?? '');
  useEffect(() => {
    // Signed in with Google: notes carry that name unless another was given
    if (!author) api.googleStatus().then((g) => g.name && setAuthor((a) => a || g.name!)).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadNotes = useCallback(async () => {
    if (!project) return;
    const events = await api.notes(project).catch(() => null);
    // Notes are only ever added, so the same number means the same notes
    if (events && project === currentProject.current) setNoteEvents((old) => (old.length === events.length ? old : events));
  }, [project]);
  // Reset notes only on project change so resolving Drive status never wipes an active note draft.
  useEffect(() => {
    setNoteEvents([]);
    setNoteDraft(null);
    setActiveNote(null);
    void loadNotes();
  }, [loadNotes]);
  useEffect(() => {
    if (!project) return;
    const id = window.setInterval(() => !document.hidden && void loadNotes(), driveLinked ? 4000 : 15000);
    return () => window.clearInterval(id);
  }, [project, loadNotes, driveLinked]);

  /** Each note with its words' place now, in reading order */
  const notes = useMemo<PlacedNote[]>(() => {
    const order = main ? documentFiles(main, (p) => buffers.current.get(p)).map((d) => d.path) : [];
    const rank = (file: string) => (order.includes(file) ? order.indexOf(file) : order.length);
    return noteThreads(noteEvents)
      .map((n) => {
        const text = buffers.current.get(n.file);
        const at = text === undefined ? null : locateAnchor(text, n.anchor);
        return { ...n, place: at && { ...at, line: lineAt(text!, at.from) } };
      })
      .sort((a, b) => rank(a.file) - rank(b.file) || a.file.localeCompare(b.file) || (a.place?.from ?? Infinity) - (b.place?.from ?? Infinity));
    // buffers isn't state: textsVersion, files and dirty say when its texts changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [noteEvents, textsVersion, files, dirty, main]);
  const openNotes = notes.filter((n) => !n.resolved).length;
  const editorNotes = useMemo(() => {
    const filtered = notes
      .filter((n) => n.file === editorPath && n.place && (!n.resolved || n.id === activeNote))
      .map((n) => ({ id: n.id, from: n.place!.from, to: n.place!.to, active: n.id === activeNote }));
    return filtered.length ? filtered : EMPTY_NOTES;
  }, [notes, editorPath, activeNote]);
  const onNoteClick = useStable((id: string) => {
    setActiveNote(id);
    setFilesHidden(false);
    setSideView('notes');
  });
  const addNoteEvent = async (event: NewNoteEvent): Promise<NoteEvent | null> => {
    if (!project) return null;
    try {
      const e = await api.addNote(project, event);
      await loadNotes();
      return e;
    } catch (e) {
      setMessage(`Couldn't save the note: ${(e as Error).message}`);
      return null;
    }
  };
  /** Starts a note on the selected text. */
  const startNote = (): boolean => {
    const sel = previewing ? null : editor.current?.getSelection();
    const text = editorPath ? buffers.current.get(editorPath) : undefined;
    if (!sel || sel.paragraph || !sel.text.trim() || !editorPath || text === undefined) return false;
    const lead = sel.text.length - sel.text.trimStart().length;
    const quote = sel.text.trim().slice(0, 2000);
    setNoteDraft({ file: editorPath, anchor: anchorAt(text, sel.from + lead, sel.from + lead + quote.length) });
    setFilesHidden(false);
    setSideView('notes');
    return true;
  };

  /** Words of the document that's compiled */
  const words = useMemo(
    () => {
      const target = compileTarget();
      return target ? countDocument(target, (p) => buffers.current.get(p)) : null;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [compileTarget, editorPath, textsVersion, files, dirty],
  );

  // --- Spelling ---

  const [spell, setSpell] = useState<SpellSettings>(loadSpelling);
  const changeSpell = (s: SpellSettings) => {
    setSpell(s);
    saveSpelling(s);
  };
  useEffect(() => {
    if (!desktop?.setSpelling) return;
    void desktop.setSpelling(spell.on, spell.languages).then((used) => {
      recheckSpelling();
      const missing = spell.on ? spell.languages.filter((l) => !used.includes(l)) : [];
      if (missing.length) setMessage(`No spelling dictionary for ${missing.join(', ')} here.`);
    });
  }, [spell]);

  /** A menu below a button */
  const [buttonMenu, setButtonMenu] = useState<{ x: number; y: number; items: MenuEntry[] } | null>(null);
  const menuBelow = (e: React.MouseEvent, items: MenuEntry[]) => {
    const r = e.currentTarget.getBoundingClientRect();
    setButtonMenu({ x: r.left, y: r.bottom + 4, items });
  };
  const paperMenu = (): MenuEntry[] => [
    { label: 'Submission package (.zip)…', run: openSubmission },
    { label: 'PDF with marked changes…', run: openChanges },
    { label: 'Answer the referees…', run: openResponse },
    'separator',
    { label: 'Check the references…', run: openBibCheck },
    { label: 'Check the numbers…', run: openNumbers },
    { label: 'Check with Paperpal…', run: openPaperpal },
  ];
  const spellMenu = (): MenuEntry[] => {
    if (!canChooseLanguages) {
      return [
        { label: spell.on ? 'Turn off spell checking' : 'Check spelling as you type', run: () => changeSpell({ ...spell, on: !spell.on }) },
        { heading: 'Uses your browser’s dictionaries. Suggestions: Shift + right-click.' },
      ];
    }
    const toggle = (id: string) => {
      const on = spell.on && spell.languages.includes(id);
      const languages = on ? spell.languages.filter((l) => l !== id) : [...(spell.on ? spell.languages : []), id];
      changeSpell({ on: languages.length > 0, languages: languages.length ? languages : [id] });
    };
    return [
      { heading: 'Check spelling in' },
      ...SPELL_LANGUAGES.map(([id, name]) => ({ label: name, hint: spell.on && spell.languages.includes(id) ? '✓' : '', run: () => toggle(id) })),
      'separator',
      { label: spell.on ? 'Turn off' : 'Turn on', run: () => changeSpell({ ...spell, on: !spell.on }) },
    ];
  };

  /** Right-click in the editor: AI on the selection (or paragraph), and the clipboard. */
  const [editorMenu, setEditorMenu] = useState<{ x: number; y: number; items: MenuEntry[] } | null>(null);
  const openEditorMenu = (x: number, y: number) => {
    const sel = editor.current?.getSelection() ?? null;
    const explicit = !!sel && !sel.paragraph;
    const agent = currentAgent(agents, agentSettings);
    const clip = (command: 'cut' | 'copy' | 'paste' | 'selectAll', key: string) => () =>
      void editor.current?.edit(command).then((ok) => {
        if (!ok && command === 'paste') setMessage(`Paste with ${key}: the clipboard can't be read from the menu here.`);
      });
    const items: MenuEntry[] = [];
    const wrong = editor.current?.getMisspelled();
    if (wrong) {
      const { docId: id, from, to, word } = wrong;
      items.push({ heading: `Spelling · ${word}` });
      for (const s of wrong.suggestions.slice(0, 5)) items.push({ label: s, run: () => void editor.current?.replaceRange(id, from, to, word, s) });
      items.push(
        {
          label: 'Add to dictionary',
          run: () => void desktop?.addWord?.(word).then(recheckSpelling),
        },
        'separator',
      );
    }
    const inMath = !!editor.current?.getMath();
    items.push({ label: inMath ? 'Edit formula…' : explicit ? 'Make a formula of the selection…' : 'Insert formula…', hint: keys('Ctrl+Shift+M'), run: openFormula });
    const doc = editor.current?.getDocument();
    if (editorPath?.endsWith('.tex')) items.push({ label: doc && tableAt(doc.text, doc.pos) ? 'Edit table…' : 'Insert table…', run: openTable });
    if (explicit) items.push({ label: 'Add a note…', run: () => void startNote() });
    items.push('separator');
    if (sel && sel.text.trim()) {
      const words = sel.text.split(/\s+/).filter(Boolean).length;
      items.push(
        { heading: explicit ? `AI · selected text (${words} ${words === 1 ? 'word' : 'words'})` : `AI · this paragraph (${words} words)` },
        { label: 'Academic tone', run: () => openAssist({ action: 'polish' }) },
        { label: 'Fix grammar', run: () => openAssist({ action: 'grammar' }) },
        { label: 'Shorten', run: () => openAssist({ action: 'shorten' }) },
        { label: 'Translate to English', run: () => openAssist({ action: 'translate' }) },
        { label: 'Ask, or say what to do…', hint: keys('Ctrl+Shift+A'), run: () => openAssist({ writing: true }) },
      );
      // Agents SynTeX can talk to work from the assistant; the others in the terminal
      if (!chatAgent(agents, agentSettings) && agent?.installed) items.push({ label: `Ask ${agent.name} about this…`, run: () => askAgentAbout(sel) });
      items.push('separator');
    }
    if (explicit) {
      items.push({ label: 'Cut', hint: keys('Ctrl+X'), run: clip('cut', keys('Ctrl+X')) });
      items.push({ label: 'Copy', hint: keys('Ctrl+C'), run: clip('copy', keys('Ctrl+C')) });
    }
    items.push({ label: 'Paste', hint: keys('Ctrl+V'), run: clip('paste', keys('Ctrl+V')) });
    items.push({ label: 'Select all', hint: keys('Ctrl+A'), run: clip('selectAll', keys('Ctrl+A')) });
    setEditorMenu({ x, y, items });
  };

  /** "Save PDF": the compiled PDF into the project folder, without asking where */
  const savePdf = useCallback(async () => {
    if (!project || !pdfFile) return;
    try {
      const r = await api.savePdf(project, pdfFile);
      await refreshFiles(project);
      const text = `PDF saved in the project folder: ${r.path}`;
      setMessage(text);
      if (desktop?.showFolder) {
        const folder = r.full.slice(0, Math.max(r.full.lastIndexOf('/'), r.full.lastIndexOf('\\')));
        setMessageAction({ for: text, label: 'Show in folder', run: () => void desktop?.showFolder?.(folder) });
      }
    } catch (e) {
      setMessage(`Couldn't save the PDF: ${(e as Error).message}`);
    }
  }, [project, pdfFile, refreshFiles]);

  // --- SyncTeX ---------------------------------------------------------------

  /** Open the source of the spot double-clicked in the PDF. */
  const syncFromPdf = useCallback(
    async (page: number, x: number, y: number) => {
      if (!project || !pdfFile) return;
      try {
        const { result } = await api.synctexInverse(project, pdfFile, page, x, y);
        if (project !== currentProject.current) return;
        if (!result) return setMessage('No source line found for this spot in the PDF.');
        const f = files.find((x) => x.path === result.file);
        if (!f) return setMessage(`The source file isn't in the project: ${result.file}`);
        if (f.path !== editorPath || selected !== f.path) await openFile(project, f);
        if (project !== currentProject.current) return;
        showSide('tex');
        setReveal({ line: result.line, nonce: Date.now() });
      } catch (e) {
        if (project === currentProject.current) setMessage((e as Error).message);
      }
    },
    [project, pdfFile, files, editorPath, selected, openFile, showSide],
  );

  /** The LaTeX that printed a passage of the PDF: the paragraph SyncTeX gives for its first and last line */
  const sourceOf = async (s: PdfSelection): Promise<PdfPassage['source']> => {
    if (!project || !pdfFile || !s.boxes.length) return undefined;
    const [proj, pdf] = [project, pdfFile];
    const at = (b: PdfSelection['boxes'][number]) =>
      api.synctexInverse(proj, pdf, s.page, b.x + b.w / 2, b.y + b.h / 2).then((r) => r.result, () => null);
    const [first, last] = await Promise.all([at(s.boxes[0]!), at(s.boxes.at(-1)!)]);
    if (proj !== currentProject.current) return undefined;
    const start = first ?? last;
    const text = start?.file ? buffers.current.get(start.file) : undefined;
    if (!start?.file || text === undefined) return undefined;
    const part = paragraphAround(text, start.line, last?.file === start.file ? last.line : start.line);
    return part ? { file: start.file, ...part } : undefined;
  };

  /** A question about text selected in the PDF: only answered, in the AI assistant's conversation. */
  const askAboutPdf = useStable(async (s: PdfSelection, question: string) => {
    if (!project) return;
    const proj = project;
    await saveAll().catch((e) => {
      throw new Error(`Couldn't save: ${(e as Error).message}`);
    });
    if (proj !== currentProject.current) return;
    const passage = passageOf(s, await sourceOf(s));
    if (proj !== currentProject.current) return;
    const agent = chatAgent(agents, agentSettings);
    if (!agent) return void askProject(proj, question, passage.source?.file ?? editorPath ?? undefined, undefined, passage);
    void sendToAgent(proj, agent.name, {
      agent: agent.id,
      model: agentSettings.model[agent.id] || undefined,
      effort: chosenEffort(agent, agentSettings) || undefined,
      message: question,
      answerOnly: true,
      file: editorPath ?? undefined,
      main: main ?? undefined,
      pdf: passage,
    });
  });
  const askVia = chatAgent(agents, agentSettings)?.name ?? 'AI';
  const pdfAsk = useMemo<PdfAsk | undefined>(
    () => (project ? { project, ready: assistReady, via: askVia, send: askAboutPdf, openSettings: openAiSettings, openAssistant: assist } : undefined),
    [project, assistReady, askVia, askAboutPdf, openAiSettings, assist],
  );

  /** Show the cursor's line in the PDF. */
  const syncToPdf = useCallback(async () => {
    if (!project || !pdfFile || !editorPath) return;
    const cur = editor.current?.getCursorLine();
    if (!cur) return;
    try {
      const { boxes } = await api.synctexForward(project, pdfFile, editorPath, cur.line);
      if (project !== currentProject.current) return;
      if (!boxes.length) {
        setMessage(
          dirtyRef.current.size
            ? keys('This line wasn\'t found in the PDF. You have unsaved changes; compile with Ctrl+S first.')
            : 'This line wasn\'t found in the PDF (it may be in the preamble, a comment, or produce no output).',
        );
        return;
      }
      showSide('pdf');
      pdfViewer.current?.showBoxes(boxes);
    } catch (e) {
      if (project === currentProject.current) setMessage((e as Error).message);
    }
  }, [project, pdfFile, editorPath, showSide]);

  // --- Outline ---------------------------------------------------------------

  /** Headings of the main file and the files it brings in (or of the open .tex file, without a main file) */
  const outline = useMemo(() => {
    const root = main ?? (editorPath?.endsWith('.tex') ? editorPath : null);
    if (!root) return [];
    return buildOutline(root, (path) => buffers.current.get(path));
    // buffers isn't state: textsVersion, files and dirty say when its texts changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [main, editorPath, textsVersion, files, dirty]);

  outlineRef.current = outline;
  useEffect(markHeading, [markHeading, outline]);

  /** Click on a heading: its line in the editor */
  const openHeading = useCallback(
    async (item: OutlineItem) => {
      if (!project) return;
      const f = files.find((x) => x.path === item.file);
      if (!f) return;
      if (f.path !== editorPath || selected !== f.path) await openFile(project, f);
      showSide('tex');
      setReveal({ line: item.line, nonce: Date.now() });
    },
    [project, files, editorPath, selected, openFile, showSide],
  );

  const headingJumpGen = useRef(0);
  /** Ctrl+click on a heading: where it is in the PDF */
  const headingInPdf = useCallback(
    async (item: OutlineItem) => {
      if (!project || !pdfFile) return;
      const gen = ++headingJumpGen.current;
      try {
        // The heading's own line may give no box (e.g. a \section{…} split over lines): try the next few.
        for (let line = item.line; line <= item.line + 3; line++) {
          const { boxes } = await api.synctexForward(project, pdfFile, item.file, line);
          if (project !== currentProject.current || gen !== headingJumpGen.current) return;
          if (boxes.length) {
            showSide('pdf');
            return pdfViewer.current?.showBoxes(boxes);
          }
        }
        setMessage(
          dirtyRef.current.size
            ? keys('This heading wasn\'t found in the PDF. You have unsaved changes; compile with Ctrl+S first.')
            : 'This heading wasn\'t found in the PDF.',
        );
      } catch (e) {
        if (project === currentProject.current && gen === headingJumpGen.current) setMessage((e as Error).message);
      }
    },
    [project, pdfFile, showSide],
  );

  const jumpTo = useCallback(
    async (d: Diagnostic) => {
      if (!project || d.line === null) return;
      const target = d.file ?? compiledFile.current ?? main;
      const f = files.find((x) => x.path === target);
      if (f && (f.path !== editorPath || selected !== f.path)) await openFile(project, f);
      setReveal({ line: d.line, nonce: Date.now() });
    },
    [project, main, files, editorPath, selected, openFile],
  );

  // --- The columns: their widths and order ---

  const paneDragCleanup = useRef<(() => void) | null>(null);
  useEffect(() => () => paneDragCleanup.current?.(), []);
  /** Follows the pointer from a press on `el` until it's released; iframes don't get in the way of a captured pointer. */
  const followPointer = (e: React.PointerEvent<HTMLElement>, bodyClass: string, onMove: (x: number) => void, onEnd: (done: boolean) => void) => {
    const el = e.currentTarget;
    const move = (ev: PointerEvent) => onMove(ev.clientX);
    const finish = (done: boolean) => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', cancel);
      document.body.classList.remove(bodyClass);
      paneDragCleanup.current = null;
      onEnd(done);
    };
    const up = () => finish(true);
    const cancel = () => finish(false);
    paneDragCleanup.current?.();
    paneDragCleanup.current = cancel;
    document.body.classList.add(bodyClass);
    el.setPointerCapture(e.pointerId);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', cancel);
  };
  const paneEl = (container: Element, p: Pane) => container.querySelector<HTMLElement>(`:scope > [data-pane="${p}"]`)!;

  /** Moves the border after the i-th column shown: the two columns next to it share their width anew. */
  const startDrag = (e: React.PointerEvent<HTMLElement>, i: number) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const container = e.currentTarget.parentElement!;
    const [a, b] = [shownPanes[i], shownPanes[i + 1]];
    const left = paneEl(container, a).getBoundingClientRect();
    const width = left.width + paneEl(container, b).getBoundingClientRect().width;
    const share = panes.sizes[a] + panes.sizes[b];
    const min = Math.min(MIN_PANE / width, 0.4);
    let sizes = panes.sizes;
    followPointer(
      e,
      'dragging',
      (x) => {
        const part = Math.min(1 - min, Math.max(min, (x - left.left) / width));
        sizes = { ...panes.sizes, [a]: +(share * part).toFixed(2), [b]: +(share * (1 - part)).toFixed(2) };
        // Mutate the grid directly during the drag to avoid re-rendering the whole App at 60-120fps.
        container.style.gridTemplateColumns = paneColumns(shownPanes, sizes);
      },
      () => setPanes({ ...panes, sizes }),
    );
  };

  const placePane = (pane: Pane, at: Pane) => {
    const to = panes.order.indexOf(at);
    const order = panes.order.filter((p) => p !== pane);
    order.splice(to, 0, pane);
    setPanes({ ...panes, order });
  };
  /** The click that ends a drag doesn't open the menu */
  const paneMoved = useRef(false);
  const startPaneMove = (e: React.PointerEvent<HTMLElement>, pane: Pane) => {
    paneMoved.current = false;
    if (e.button !== 0) return;
    const container = e.currentTarget.closest('.panes')!;
    const startX = e.clientX;
    let over: Pane | null = null;
    const mark = (p: Pane | null) => {
      if (p === over) return;
      if (over) paneEl(container, over).classList.remove('drop-here');
      if (p) paneEl(container, p).classList.add('drop-here');
      over = p;
    };
    followPointer(
      e,
      'moving-pane',
      (x) => {
        if (!paneMoved.current && Math.abs(x - startX) < 6) return;
        paneMoved.current = true;
        const at = shownPanes.find((p) => {
          const r = paneEl(container, p).getBoundingClientRect();
          return x >= r.left && x <= r.right;
        });
        mark(at && at !== pane ? at : null);
      },
      (done) => {
        const target = over;
        mark(null);
        if (done && target) placePane(pane, target);
      },
    );
  };
  const paneGrip = (pane: Pane) => {
    const i = shownPanes.indexOf(pane);
    const move = (to: number, label: string): MenuEntry[] => (shownPanes[to] ? [{ label, run: () => placePane(pane, shownPanes[to]) }] : []);
    return (
      <button
        className="pane-btn icon-only pane-grip"
        onPointerDown={(e) => startPaneMove(e, pane)}
        onClick={(e) => {
          if (paneMoved.current) return void (paneMoved.current = false);
          menuBelow(e, [
            ...move(i - 1, 'Move left'),
            ...move(i + 1, 'Move right'),
            ...(pane === 'cites' ? [{ label: 'Hide', run: () => showCites(false) }] : view === 'both' ? [{ label: 'Hide', run: () => setView(pane === 'tex' ? 'pdf' : 'tex') }] : []),
          ]);
        }}
        title={`Drag to put the ${PANE_NAMES[pane]} column somewhere else; click for a menu`}
        aria-label={`Move the ${PANE_NAMES[pane]} column`}
        aria-haspopup="menu"
      >
        <Icon name="grip" size={14} />
      </button>
    );
  };
  const paneStyle = (pane: Pane): CSSProperties => {
    const i = shownPanes.indexOf(pane);
    return i < 0 ? { display: 'none' } : { order: 2 * i };
  };

  // --- Citations ---

  const citeDoc = project && citesUsed.current ? compileTarget() : null;
  const places = useMemo(
    () => (citeDoc ? citePlaces(documentFiles(citeDoc, (p) => buffers.current.get(p))) : NO_PLACES),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [citeDoc, textsVersion, files, dirty],
  );
  const citedEntries = useMemo(() => {
    const keys = new Set(places.flatMap((p) => p.keys));
    const m = new Map<string, CitedEntry>();
    if (keys.size) {
      for (const { file, entry } of getBibData()) {
        if (keys.has(entry.key) && !m.has(entry.key)) m.set(entry.key, { ...toCiteEntry(file, entry), eprint: entry.fields.eprint?.value ?? null });
      }
    }
    return m;
  }, [places, getBibData]);
  /** The citing sentence the cursor is in, for the column to follow */
  const [citeCurrent, setCiteCurrent] = useState<CitePlace | null>(null);
  const cursorPos = useRef(0);
  const markCite = useCallback(() => {
    const at = cursorPos.current;
    setCiteCurrent(places.find((p) => p.file === editorPath && p.from <= at && at <= p.to) ?? null);
  }, [places, editorPath]);
  useEffect(markCite, [markCite]);
  const onCursor = useStable((pos: number) => {
    cursorPos.current = pos;
    markCite();
  });
  const showSource = (path: string, start: PdfStart) => {
    showSide('pdf');
    setSourcePdf({ path, start });
  };
  const library = () => getBibData().map(({ file, entry }) => ({ ...toCiteEntry(file, entry), eprint: entry.fields.eprint?.value ?? null }));
  /** Cites a paper that was found: its entry goes to the .bib file unless it's there, and its key into the sentence. */
  const useSource = async (place: CitePlace, old: string | null, found: { key: string | null; doi: string | null }, beside: boolean): Promise<string> => {
    if (!project || !citeDoc) throw new Error('No project is open.');
    let key = found.key;
    if (!key) {
      if (!found.doi) throw new Error('This paper has no DOI to make its entry from.');
      const all = [...buffers.current.keys()].filter((p) => p.endsWith('.bib'));
      const entry = await api.doi(found.doi, getBibData().map((b) => b.entry.key));
      const [bibPath = 'refs.bib'] = bibFilesOf(citeDoc, documentFiles(citeDoc, readBuffer), all);
      await addToBib(bibPath, entry.bibtex);
      key = entry.key;
    }
    // The text may have moved on since the sentence was read
    const doc = documentFiles(citeDoc, readBuffer).find((d) => d.path === place.file);
    const now = doc && sameSentence(doc, place);
    if (!doc || !now) throw new Error(`The sentence in ${place.file} has changed; its entry "${key}" is in the .bib file.`);
    const text = old === null ? addCite(doc.text, doc.masked, now, key) : replaceCite(doc.text, doc.masked, now, old, key, beside);
    const next = new Map([[place.file, text]]);
    const before = await rewriteFiles(next);
    offerUndo(old === null || beside ? `Cited ${key} in ${place.file}.` : `Cited ${key} in place of ${old} in ${place.file}.`, before, next);
    return key;
  };
  /** Cited papers' PDFs, into their folder; a name that's taken gets a number */
  const addSourcePdfs = async (folder: string, picked: File[]): Promise<string[]> => {
    if (!project) return [];
    const taken = new Set(files.map((f) => f.path.toLowerCase()));
    const paths: string[] = [];
    for (const file of picked) {
      const name = safeFileName(file.name).replace(/\.pdf$/i, '');
      let path = `${folder}/${name}.pdf`;
      for (let n = 2; taken.has(path.toLowerCase()); n++) path = `${folder}/${name}-${n}.pdf`;
      taken.add(path.toLowerCase());
      await api.upload(project, path, file);
      paths.push(path);
    }
    await refreshFiles(project);
    return paths;
  };

  const fileDiagnostics = useMemo(() => result?.diagnostics.filter((d) => d.file === editorPath) ?? [], [result, editorPath]);
  const showComments = useCallback(() => toggleComments(false), [toggleComments]);
  const editorContextMenu = useStable(openEditorMenu);
  const pdfUrl = project && pdfFile && pdfVersion > 0 ? api.pdfUrl(project, pdfFile, pdfVersion) : null;

  return (
    <div className="app">
      <header className="topbar">
        <div className="tb-section tb-brand">
          <span className="logo" title="SynTeX">
            <img src="/favicon.svg" alt="" width={26} height={26} />
            <Wordmark height={20} />
          </span>
          <ProjectMenu
            projects={projectsByRecent}
            current={project}
            onSwitch={(name) => void switchProject(name)}
            onHide={(names) => {
              setProjects((list) => list.map((p) => (names.includes(p.name) ? { ...p, inMenu: false } : p)));
              api
                .hideFromMenu(names)
                .then(async () => setProjects(await api.projects()))
                .catch((e) => setMessage(`Couldn't change the project menu: ${(e as Error).message}`));
            }}
            onAllProjects={openProjects}
          />
          <button className="tb-btn icon-only" onClick={openProjects} title="All projects: open, create, rename, duplicate, remove">
            <Icon name="grid" size={17} />
          </button>
        </div>

        <div className="tb-section tb-main">
          <div className="compile-group">
            <button
              className="compile-btn"
              onClick={saveAndCompile}
              disabled={compiling || !main}
              title={tectonic ? `Save and compile with ${tectonic} (${keys('Ctrl+S')})` : keys('Save and compile (Ctrl+S)')}
            >
              {compiling ? <span className="spinner" /> : <Icon name="play" size={15} />}
              <span className="label">{compiling ? 'Compiling…' : 'Compile'}</span>
              <kbd>{keys('Ctrl+S')}</kbd>
            </button>
            <label
              className={`auto-toggle${autoCompile ? ' on' : ''}`}
              title={
                autoCompile
                  ? 'Auto is on: the paper is saved and compiled when you pause typing, when its files change outside SynTeX, and on opening if it changed'
                  : keys('Auto is off: it compiles only when you press Compile (Ctrl+S). Turn on to compile as you type.')
              }
            >
              <input type="checkbox" role="switch" checked={autoCompile} onChange={(e) => toggleAuto(e.target.checked)} />
              <span>Auto</span>
              <span className="auto-switch" />
            </label>
          </div>

          <div className={`ai-group${assistReady ? '' : ' off'}`}>
            <button
              className="ai-btn"
              aria-label={assistReady ? 'AI assistant' : 'Set up AI'}
              onClick={assistReady ? assist : openAiSettings}
              disabled={assistReady && !project}
              title={assistReady ? keys('AI assistant: ask about the project, have its files changed, or rewrite the selected text (Ctrl+Shift+A)') : 'Set up AI: connect an API key or choose an agent'}
            >
              <Icon name="aiLines" size={17} />
              <span className={`label${assistWorking ? ' ai-busy' : ''}`}>{assistReady ? (assistWorking ? 'Working…' : 'Assistant') : 'Set up'}</span>
            </button>
            <button className="ai-settings" onClick={openAiSettings} title={aiConnected ? 'Settings: AI models and agents per option, PDF translation' : 'AI not connected: click to set up (also PDF translation)'}>
              <Icon name="sliders" size={15} />
              <span className={`ai-dot${aiConnected ? ' on' : ''}`} />
            </button>
          </div>

          <div className="tb-tools" role="group" aria-label="Add to the paper">
            <button className="tb-btn" onClick={addFromDoi} disabled={!project} title="Add a BibTeX entry from a DOI">
              <Icon name="book" />
              <span className="label">Reference</span>
            </button>
            <button className="tb-btn" onClick={openFormula} disabled={!editorDoc || previewing} title={keys('Formula editor: symbols, live preview, numbered equations (Ctrl+Shift+M or Alt+=)')}>
              <Icon name="sigma" />
              <span className="label">Formula</span>
            </button>
            <button className="tb-btn" onClick={openTable} disabled={!editorDoc || previewing} title="Table editor: type or paste from Excel; with the cursor in a table, edit it">
              <Icon name="table" />
              <span className="label">Table</span>
            </button>
          </div>
          <div className="tb-tools" role="group" aria-label="Send to a journal">
            <button className="tb-btn" onClick={openConvert} disabled={!project || !main} title="Convert the draft to a journal format">
              <Icon name="convert" />
              <span className="label">Journal</span>
            </button>
            <button className="tb-btn" onClick={(e) => menuBelow(e, paperMenu())} disabled={!project || !main} aria-haspopup="menu" title="For submitting: the .zip package, a PDF with marked changes, the answer to the referees, and checks of the references and numbers">
              <Icon name="package" />
              <span className="label">Submit</span>
              <Icon name="chevron" size={13} className="tb-more" />
            </button>
          </div>
        </div>

        <div className="tb-section tb-end">
          <div className="view-switch" role="group" aria-label="Show">
            {VIEWS.map(([v, label, title]) => (
              <button key={v} className={view === v ? 'on' : ''} aria-pressed={view === v} onClick={() => setView(v)} title={title}>
                {label}
              </button>
            ))}
          </div>
          <button className={`tb-btn cites-toggle${citesOn ? ' on' : ''}`} aria-pressed={citesOn} onClick={() => showCites(!citesOn)} title="Citations column: do the cited papers say what your sentences say?">
            <Icon name="quote" />
            <span className="label">Citations</span>
          </button>
          <button
            className={`tb-btn icon-only${terminal === 'open' ? ' on' : ''}`}
            aria-pressed={terminal === 'open'}
            onClick={toggleTerminal}
            disabled={!project}
            title="Terminal in the project folder (Ctrl+`)"
            aria-label="Terminal"
          >
            <Icon name="terminal" />
          </button>
          {tectonic === null && <span className="tb-warn" title="Compiling won't work until Tectonic is installed">Tectonic missing</span>}
          <button
            className={`tb-btn drive-status ${!driveLinked ? 'off' : sync?.state ?? ''}`}
            onClick={openGoogle}
            title={
              driveLinked
                ? sync?.error
                  ? `Google Drive: ${sync.error}`
                  : 'Synced with Google Drive: click for sharing and sync settings'
                : 'Share this project with Google Drive, or open a shared one'
            }
          >
            <Icon name="cloud" />
            <span className="label">
              {!driveLinked
                ? 'Drive'
                : sync?.state === 'offline'
                  ? 'Offline'
                  : sync?.state === 'disconnected'
                    ? 'Not connected'
                    : sync?.state === 'error'
                      ? 'Sync error'
                      : dirty.size || sync?.pending
                        ? 'Sending…'
                        : `Synced${sync?.lastSync ? ` · ${ago(sync.lastSync)}` : ''}`}
            </span>
          </button>
          <ThemeButton />
          <button
            className={`tb-btn icon-only update-status${update?.available ? ' available' : ''}`}
            onClick={() => openUpdates(!update?.available)}
            title={
              update?.available
                ? update.kind === 'git'
                  ? `A new version of SynTeX is available (${update.behind} change${update.behind === 1 ? '' : 's'})`
                  : `SynTeX ${update.latest} is available`
                : update
                  ? `SynTeX ${update.current}: check for a newer version`
                  : 'Check for a newer version of SynTeX'
            }
          >
            <Icon name="update" size={17} />
            {update?.available && <span className="badge-dot" />}
          </button>
        </div>
      </header>

      {message && (
        <div className="banner" onClick={() => setMessage(null)}>
          {message}{' '}
          {messageAction?.for === message && (
            <button
              className="link"
              onClick={(e) => {
                e.stopPropagation();
                setMessage(null);
                messageAction.run();
              }}
            >
              {messageAction.label}
            </button>
          )}{' '}
          <span className="muted">(click to dismiss)</span>
        </div>
      )}

      <div className="workspace">
        <aside className={`sidebar${sideView === 'files' ? '' : ' wide'}`} hidden={filesHidden}>
          {project && (
            <div className="side-tabs" role="tablist">
              {(
                [
                  ['files', 'Files', 'folder', 'The project’s files'],
                  ['search', 'Search', 'search', keys('Search and replace in all files (Ctrl+Shift+F)')],
                  ['notes', 'Notes', 'note', 'Notes on the text, for you and your co-authors'],
                ] as const
              ).map(([id, label, icon, title]) => (
                <button key={id} role="tab" aria-selected={sideView === id} className={sideView === id ? 'on' : ''} title={title} onClick={() => (id === 'search' ? openSearch() : setSideView(id))}>
                  <Icon name={icon} size={14} />
                  <span>{label}</span>
                  {id === 'notes' && openNotes > 0 && <span className="count">{openNotes}</span>}
                </button>
              ))}
            </div>
          )}
          {project && sideView === 'search' && (
            <SearchPanel
              key={project}
              texts={searchTexts}
              version={`${textsVersion}/${files.length}/${dirty.size}`}
              start={searchStart}
              onOpen={(file, from, to) => void goTo(file, { from, to })}
              onReplace={async (next, count) => {
                try {
                  const before = await rewriteFiles(next);
                  offerUndo(`Replaced ${count} ${count === 1 ? 'match' : 'matches'} in ${next.size} ${next.size === 1 ? 'file' : 'files'}.`, before, next);
                } catch (e) {
                  setMessage(`Couldn't replace: ${(e as Error).message}`);
                }
              }}
            />
          )}
          {project && sideView === 'notes' && (
            <NotesPanel
              notes={notes}
              author={author}
              onAuthor={(name) => {
                setAuthor(name);
                localStorage.setItem('syntex.author', name);
              }}
              draft={noteDraft}
              onDraft={setNoteDraft}
              onNew={startNote}
              active={activeNote}
              onActivate={setActiveNote}
              onOpen={(n) => void goTo(n.file, n.place ? { from: n.place.from, to: n.place.to } : { line: n.anchor.line })}
              onAdd={async (d, text) => {
                const e = await addNoteEvent({ type: 'note', thread: '', by: author, file: d.file, anchor: d.anchor, text });
                if (!e) return false;
                setNoteDraft(null);
                setActiveNote(e.id);
                return true;
              }}
              onReply={async (n, text) => !!(await addNoteEvent({ type: 'reply', thread: n.id, by: author, text }))}
              onAct={async (n, what) => {
                if (!(await addNoteEvent({ type: what, thread: n.id, by: author }))) return false;
                if (what !== 'reopen') setActiveNote(null);
                return true;
              }}
              shared={driveLinked}
            />
          )}
          <div className="sidebar-scroll" hidden={sideView !== 'files'}>
            {peers.length > 0 && (
              <div className="here-now">
                <div className="sidebar-title">Here now</div>
                <ul>
                  {peers.map((p) => (
                    <li
                      key={p.id}
                      className={p.file && p.file === editorPath ? 'same-file' : ''}
                      style={{ '--peer': p.color } as CSSProperties}
                      onClick={() => goToPeer(p)}
                      title={p.file ? `Go to ${p.file}${p.line ? `, line ${p.line}` : ''}` : undefined}
                    >
                      <span className="peer" style={{ background: p.color }}>
                        {initials(p.name)}
                      </span>
                      <span className="here-now-text">
                        <span className="here-now-name">{p.name}</span>
                        <span className="here-now-where">
                          {p.file ? `${p.file}${p.line ? ` · line ${p.line}` : ''}` : 'No file open'}
                          {p.file && p.file === editorPath && <b> · your file</b>}
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {project && (
              <FileTree
                key={project}
                project={project}
                files={files}
                folders={folders}
                openPath={selected}
                main={main}
                dirty={dirty}
                onOpen={(f) => {
                showSide('tex');
                return openFile(project, f);
              }}
                onNewFile={newFile}
                onNewFolder={newFolder}
                onUpload={upload}
                onRename={renamePath}
                onDelete={deletePath}
                onDuplicate={duplicatePath}
                onMove={moveInto}
                onSetMain={setMainFile}
                onDownload={downloadFile}
                onCopyPath={copyPath}
                insertTarget={editorPath?.endsWith('.tex') ? editorPath : null}
                onInsert={(path) => {
                  const text = referenceTo(path);
                  if (text) editor.current?.insert(text.replace(/\n+$/, ''), 'below');
                }}
                canInsert={(path) => referenceTo(path) !== null}
                onReveal={desktop?.showFolder && projectPath ? revealPath : undefined}
                peers={peersByFile}
              />
            )}
          </div>
          {project && sideView === 'files' && (
            <Outline
              items={outline}
              current={outlineCurrent}
              onOpen={openHeading}
              onShowInPdf={headingInPdf}
              pdfReady={!!pdfUrl}
            />
          )}
        </aside>

        <div className="panes" style={{ gridTemplateColumns: paneColumns(shownPanes, panes.sizes) }}>
          <section className="editor-pane" data-pane="tex" style={paneStyle('tex')}>
            <div className="pane-title">
              {paneGrip('tex')}
              <button
                className={`pane-btn icon-only files-toggle${filesHidden ? '' : ' on'}`}
                onClick={toggleFiles}
                title={keys(filesHidden ? 'Show the files column (Ctrl+B)' : 'Hide the files column (Ctrl+B)')}
                aria-pressed={!filesHidden}
              >
                <Icon name="sidebar" size={15} />
              </button>
              <span className="pane-file">{selected ?? 'No file selected'}</span>
              {!previewing &&
                (peersByFile.get(editorPath ?? '') ?? []).map((p) => (
                  <button
                    key={p.id}
                    className="peer-here"
                    style={{ background: p.color }}
                    onClick={() => goToPeer(p)}
                    title={`${p.name} is working in this file too${p.line ? `: click to go to line ${p.line}` : ''}`}
                  >
                    {p.name} is editing this file{p.line ? ` · line ${p.line}` : ''}
                  </button>
                ))}
              <span className="grow" />
              {editorPath && !previewing && (
                <>
                  <button
                    className={`pane-btn ${hideComments ? 'on' : ''}`}
                    onClick={() => toggleComments(!hideComments)}
                    title={hideComments ? 'Comments are hidden; show them' : keys('Hide comment lines and end-of-line comments (the text is unchanged). Ctrl+/ comments or uncomments lines.')}
                  >
                    <Icon name="comment" size={14} />
                    {hideComments ? 'Show comments' : 'Hide comments'}
                  </button>
                  {isProse(editorPath) && (
                    <button className={`pane-btn${spell.on ? ' on' : ''}`} onClick={(e) => menuBelow(e, spellMenu())} aria-haspopup="menu" title="Check the spelling as you type (commands and formulas are left alone)">
                      <Icon name="spell" size={14} />
                      Spelling
                    </button>
                  )}
                  <button className="pane-btn" onClick={openHistory} title="Earlier versions of this file">
                    <Icon name="history" size={14} />
                    History
                  </button>
                </>
              )}
              {editorPath?.endsWith('.tex') && !previewing && pdfUrl && (
                <button className="pane-btn" onClick={syncToPdf} title={keys('Show the cursor\'s line in the PDF (Alt+Enter)')}>
                  <Icon name="locate" size={14} />
                  Show in PDF
                </button>
              )}
            </div>
            {previewing && project && selectedFile && (
              <FilePreview
                file={selectedFile}
                url={api.rawUrl(project, selectedFile.path, fileVersion)}
                canInsert={!!(lastTex.current ?? main)}
                onInsert={(snippet) => insertIntoTex(snippet.replace(/\n+$/, ''), true)}
              />
            )}
            <div className="editor-host" hidden={previewing}>
              <Editor
                ref={editor}
                docId={editorDoc?.id ?? null}
                content={editorDoc?.content ?? null}
                diagnostics={fileDiagnostics}
                compile={result}
                reveal={reveal}
                onChange={onChange}
                getCompletionData={getCompletionData}
                onAssist={assistText}
                onFormula={openFormula}
                onSyncToPdf={syncToPdf}
                hideComments={hideComments}
                onShowComments={showComments}
                peers={editorPeers}
                onCursorLine={onCursorLine}
                onCursor={onCursor}
                onContextMenu={editorContextMenu}
                notes={editorNotes}
                onNoteClick={onNoteClick}
                onPasteImage={pasteImage}
                spell={spell.on && isProse(editorPath)}
              />
              {editorMenu && <ContextMenu {...editorMenu} onClose={() => setEditorMenu(null)} />}
            </div>
            <LogPanel
              result={result}
              compiling={compiling}
              onJump={jumpTo}
              words={words}
              onAiFix={aiFix}
              fixAgent={fixRoute?.via === 'agent' ? (agents?.find((a) => a.id === fixRoute.agent)?.name ?? fixRoute.agent) : null}
            />
            {/* Under the TeX side only: the PDF keeps the full height. */}
              {project && terminal !== 'closed' && (
                <TerminalPanel
                  project={project}
                  folder={current?.path}
                  visible={terminal === 'open'}
                  agent={agentRequest}
                  agents={agents}
                  agentSettings={agentSettings}
                  onAgentSettings={changeAgentSettings}
                  onStartAgent={startAgent}
                  onHide={() => setTerminal('hidden')}
                  onClose={() => {
                    setTerminal('closed');
                    setAgentRequest(null);
                  }}
                />
              )}
          </section>
          <section className="cite-pane" data-pane="cites" style={paneStyle('cites')}>
            {project && citeDoc && (
              <CitationPanel
                key={`${project}/${citeDoc}`}
                project={project}
                main={citeDoc}
                places={places}
                entries={citedEntries}
                files={files}
                compiled={pdfVersion}
                current={citeCurrent}
                onOpen={(p) => void goTo(p.file, { from: p.from, to: p.to })}
                onShowSource={showSource}
                onShowInBib={showInBib}
                onAddPdfs={addSourcePdfs}
                library={library}
                sentences={() => sentencePlaces(documentFiles(citeDoc, readBuffer))}
                onUseSource={useSource}
                aiReady={aiConnected}
                onSetUpAi={openAiSettings}
                lead={paneGrip('cites')}
              />
            )}
          </section>
          <section className="pdf-pane" data-pane="pdf" style={paneStyle('pdf')}>
            {sourcePdf && project && (
              <>
                <div className="source-bar">
                  <button className="pane-btn accent" onClick={() => setSourcePdf(null)}>
                    ← Your paper
                  </button>
                  <span title={sourcePdf.path}>{sourcePdf.path.split('/').pop()}</span>
                </div>
                <PdfViewer key={sourcePdf.path} url={api.rawUrl(project, sourcePdf.path)} start={sourcePdf.start} lead={paneGrip('pdf')} />
              </>
            )}
            <div className="own-pdf" hidden={!!sourcePdf}>
              <PdfViewer
                ref={pdfViewer}
                url={pdfUrl}
                onInverse={syncFromPdf}
                onSave={savePdf}
                lookupCite={lookupCite}
                onShowInBib={showInBib}
                ask={pdfAsk}
                lead={paneGrip('pdf')}
              />
            </div>
          </section>
          {shownPanes.slice(1).map((_, i) => (
            <div key={i} className="divider" style={{ order: 2 * i + 1 }} onPointerDown={(e) => startDrag(e, i)} />
          ))}
        </div>
      </div>
      {buttonMenu && <ContextMenu {...buttonMenu} onClose={() => setButtonMenu(null)} />}
      {dialog}
    </div>
  );
}
