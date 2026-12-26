import type { PdfPassage } from '../../shared/pdfPassage.ts';
import type { NewNoteEvent, NoteEvent } from '../../shared/notes.ts';
import type { CitedWork, SourcePdf, Verdict } from '../../shared/citeCheck.ts';

export interface ProjectInfo {
  name: string;
  path: string;
  /** A folder outside the projects folder, added with "Open folder". */
  linked: boolean;
  missing?: boolean;
  /** Last opened in SynTeX (ms) */
  opened?: number;
  /** Last change at the top of the project folder (ms) */
  modified?: number;
  /** Synced with Google Drive */
  drive?: boolean;
  /** Shown in the top bar's project menu (opening the project puts it back) */
  inMenu?: boolean;
}

export interface FileEntry {
  path: string;
  type: 'text' | 'binary';
  size: number;
  /** Last modified (ms) */
  mtime: number;
}

export interface Diagnostic {
  file: string | null;
  line: number | null;
  severity: 'error' | 'warning';
  message: string;
}

export interface CompileResult {
  ok: boolean;
  durationMs: number;
  pdf: boolean;
  diagnostics: Diagnostic[];
  output: string;
  /** Set when a project shared with Google Drive couldn't be synced before compiling */
  syncWarning?: string;
}

export type PaperpalCheckKey = 'plagiarism' | 'references' | 'journal';

export interface PaperpalStatus {
  connected: boolean;
  /** Words left for each check, as far as known: Paperpal only tells them along with a check */
  quota: Partial<Record<PaperpalCheckKey, { remaining: number; total: number; renewed: string | null }>>;
}

export interface PaperpalRun {
  id: string;
  main: string;
  /** When the PDF was sent (ms) */
  at: number;
  running: boolean;
  checks: {
    key: string;
    label: string;
    status: 'queued' | 'running' | 'complete' | 'failed' | 'unavailable';
    summary: string;
    findings: string[];
    report: string | null;
  }[];
  blocked: { key: string; reason: string }[];
  problem?: string;
}

export interface GoogleStatus {
  /** A Google OAuth client is set up */
  configured: boolean;
  /** env: SYNTEX_GOOGLE_* variables (can't be changed in the app); file: saved in the app; builtin: in a desktop build of one's own */
  clientSource: 'env' | 'file' | 'builtin' | null;
  clientId: string | null;
  connected: boolean;
  /** Google granted access to Drive files (it can be unticked on Google's consent page) */
  driveAccess: boolean;
  email: string | null;
  name: string | null;
}

export interface Peer {
  id: string;
  name: string;
  color: string;
  file: string | null;
  line: number | null;
  updatedAt: number;
}

export interface SyncNotice {
  id: number;
  level: 'info' | 'warning';
  text: string;
  path?: string;
}

/** Keeping every project in Google Drive (server/src/google/backup.ts) */
export interface BackupStatus {
  auto: boolean;
  running: boolean;
  current: string | null;
  notInDrive: number;
  problems: { name: string; error: string; inDrive?: boolean }[];
  lastRun: number | null;
}

export interface DriveProject {
  folderId: string;
  name: string;
  modifiedTime?: string;
  /** Who shared it, for a project in someone else's Drive */
  sharedBy?: string;
  /** The project's name on this computer, if it's here */
  local: string | null;
}

/** A Google Drive folder to open as a project (server/src/google/backup.ts) */
export interface DriveFolder {
  id: string;
  name: string;
  /** Who shared it, for someone else's folder */
  sharedBy?: string;
  /** A SynTeX project folder */
  project: boolean;
  /** The project here that's linked to it */
  local: string | null;
}

export interface SyncStatus {
  linked: boolean;
  folderUrl?: string;
  state?: 'syncing' | 'synced' | 'offline' | 'error' | 'disconnected';
  lastSync?: number | null;
  pending?: number;
  error?: string | null;
  notices?: SyncNotice[];
  presence?: Peer[];
  me?: string;
}

/** One citing sentence checked against one source (server/src/citations.ts) */
export interface CitationResult {
  sentence: string;
  verdict: Verdict;
  purpose: string;
  reason: string;
  /** The source's own words, and their page in its PDF */
  quote: string;
  page: number | null;
}

export interface SourceResult {
  at: number;
  basis: 'pdf' | 'abstract';
  pdf: string | null;
  partial?: { read: number; pages: number };
  places: CitationResult[];
}

/** A paper that may be a better source; `key`: it's in the .bib already */
export interface SourceCandidate {
  title: string;
  authors: string;
  year: string;
  venue: string;
  doi: string | null;
  abstract: string;
  citedBy: number;
  key: string | null;
}

export interface CitationState {
  /** The folder of the cited papers' PDFs, or where it would be made */
  folder: { path: string; exists: boolean };
  pdfs: SourcePdf[];
  /** PDFs chosen by hand; null: none of them */
  chosen: Record<string, string | null>;
  results: Record<string, SourceResult>;
  /** The references' numbers in the PDF, as of the last compile; null: cited by author and year */
  numbers: Record<string, string> | null;
  /** Sentences that need a citation and have none, when they were looked for */
  claims: Claims | null;
  /** Sentences the user said need none */
  fine: string[];
}

export interface Claims {
  at: number;
  items: { sentence: string; reason: string }[];
}

/** A passage of the paper that changed since the version the referees read */
export interface PaperChange {
  id: string;
  file: string;
  line: number;
  section: string;
  old: string;
  now: string;
}

export interface RefereeComment {
  id: string;
  reviewer: string;
  comment: string;
}

export interface DraftReply {
  id: string;
  done: 'yes' | 'partly' | 'no' | 'none';
  /** PaperChange ids */
  changes: string[];
  reply: string;
  todo: string;
}

/** What's been done on the answer to the referees */
export interface ResponseState {
  main: string;
  text: string;
  /** The version the referees read; null: not chosen */
  against: { time: number } | { file: string } | null;
  items: (RefereeComment & Partial<Omit<DraftReply, 'id'>>)[];
}

/** What a reference's publisher says about it */
export interface OnlineIssue {
  kind: 'retracted' | 'notice' | 'published' | 'differs' | 'doi';
  message: string;
  /** Values that would put it right */
  fields?: Record<string, string>;
  /** The published version's DOI */
  replaceWith?: string;
  url?: string;
}

/** A quantity the paper gives differently in different places */
export interface NumberIssue {
  quantity: string;
  kind: 'conflict' | 'rounding';
  reason: string;
  places: { file: string; line: number; from: number; to: number; quote: string; value: string }[];
}

/** Thrown by write() when the file on disk isn't the text the editor last saw. */
export class ChangedOnDisk extends Error {}

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
  return body as T;
}

const p = (project: string) => `/api/projects/${encodeURIComponent(project)}`;

export interface DoiResult {
  doi: string;
  key: string;
  title: string;
  bibtex: string;
}

export interface RefDetails {
  doi: string | null;
  abstract: string | null;
  citedBy: number | null;
  citedByUrl: string | null;
  pdfUrl: string | null;
  landingUrl: string | null;
  source: 'openalex' | 'crossref' | null;
}

/** A word clicked in the PDF, from the free dictionaries (see server/src/dictionary.ts) */
export interface WordLookup {
  word: string;
  lemma: string | null;
  phonetic: string | null;
  english: { pos: string; definitions: { text: string; example?: string }[]; synonyms: string[] }[];
  /** The word's language, detected; null when it couldn't be */
  source: string | null;
  /** Empty when the word is already in the target language */
  translations: string[];
  errors: { english?: string; translation?: string };
}

/** The same word explained by AI in its sentence */
export interface WordExplanation {
  lemma: string;
  pos: string;
  translations: string[];
  note: string;
  english: string;
  synonyms: string[];
}

/** The email sent with free translations, and the service's daily limits without and with it */
export interface TranslateSettings {
  email: string | null;
  limits: { anonymous: number; withEmail: number };
}

/** Text selected in the PDF, from the free translation service */
export interface PassageTranslation {
  source: string | null;
  /** Null when the text is already in the target language */
  translation: string | null;
}

/** Text selected in the PDF, explained by AI */
export interface PassageExplanation {
  translation: string;
  english: string;
  terms: { term: string; translation: string }[];
}

export interface Journal {
  id: string;
  name: string;
  publisher: string;
  articleType: string;
  options: (keyof ConvertOptions)[];
  sources: string[];
}

export interface FileVersion {
  id: string;
  kind: 'auto' | 'manual' | 'original' | 'restore' | 'conflict' | 'convert' | 'agent' | 'replace';
  time: number;
  size: number;
  lines: number;
}

export interface PackageOptions {
  oneFile?: boolean;
  stripComments?: boolean;
  inlineBib?: boolean;
  withPdf?: boolean;
}

/** What a submission package holds, and what's wrong with the paper */
export interface PackagePlan {
  main: string;
  files: { name: string; source: string | null; size: number }[];
  checks: { level: 'error' | 'warning' | 'info' | 'ok'; message: string; file?: string; line?: number }[];
  zip: string;
}

export interface PackageResult extends PackagePlan {
  /** The .zip in the project folder */
  path: string;
  full: string;
  size: number;
  /** The package compiled on its own */
  test: { ok: boolean; problems: string[] };
}

/** A saved version of one of the paper's files */
export interface ChangePoint extends FileVersion {
  file: string;
}

export interface ChangesResult {
  path: string;
  full: string;
  /** Words */
  added: number;
  deleted: number;
  level: 'full' | 'plain-deletions' | 'additions';
}

export interface ConvertOptions {
  tocImage?: string;
  removeHeadings?: boolean;
  timesFont?: boolean;
  journalLook?: boolean;
  columns?: 'one' | 'two';
  citeStyle?: 'numbers' | 'super' | 'authoryear';
  refOrder?: 'citation' | 'alphabetical';
  fontSize?: 10 | 11 | 12;
  lineSpacing?: 'single' | 'onehalf' | 'double';
  lineNumbers?: boolean;
  paper?: 'a4' | 'letter';
}

/** Where a conversion is written: a new .tex file in the project, over the main file, or a separate folder */
export type ConvertTarget = { kind: 'file'; file: string } | { kind: 'replace' } | { kind: 'folder' };

export type CheckLevel = 'error' | 'warning' | 'info' | 'ok';

export interface ConvertPreview {
  journal: { id: string; name: string; articleType: string; sources: string[] };
  draft: {
    sourceClass: string;
    title: string;
    authors: { name: string; affiliations: string[]; email?: string; corresponding: boolean }[];
    keywords: string[];
    abstractWords: number;
    bodyWords: number;
    figures: number;
    tables: number;
    bibFiles: string[];
  };
  checks: { level: CheckLevel; message: string }[];
  notes: string[];
  outputProject: string;
  /** Where the copy goes, for showing */
  outputPath: string;
  outputExists: boolean;
  /** Suggested name for a new .tex file next to the main file */
  outputFile: string;
}

export type AiSource = 'settings' | 'env' | 'profile' | null;

export type AiTask = 'fix' | 'rewrite' | 'review';
export type AiProvider = 'anthropic' | 'openai' | 'gemini';

export interface AiModel {
  id: string;
  provider: AiProvider;
  name: string;
  price: string;
  note: string;
  /** Also on the provider's free tier */
  freeTier: boolean;
}

/** Each AI option that can go to its own API model or agent */
export type AiSlot = 'polish' | 'grammar' | 'shorten' | 'translate' | 'custom' | 'ask' | 'cite' | 'fix' | 'review';

/** An API model (billed to the API key) or a coding agent on this computer (its own sign-in) */
export type AiRoute = { via: 'api'; model: string } | { via: 'agent'; agent: string; model?: string; effort?: string };

export interface AiStatus {
  providers: Record<AiProvider, AiSource>;
  models: Record<AiTask, string>;
  catalog: AiModel[];
  defaultModel: string;
  routes: Record<AiSlot, AiRoute>;
  /** Where the OpenAlex key for paper searches comes from */
  openAlex: 'settings' | 'env' | null;
  /** The settings file holding the keys, on the computer running SynTeX */
  settingsFile: string;
}

export interface FixEdit {
  startLine: number;
  endLine: number;
  original: string;
  replacement: string;
}

export type RewriteAction = 'polish' | 'grammar' | 'shorten' | 'translate' | 'custom';

export type RewriteEvent =
  /** The project files the AI was given (with a custom instruction) */
  | { t: 'context'; included: string[]; omitted: string[] }
  | { t: 'delta'; text: string }
  | { t: 'done'; text: string; warnings: string[] }
  /** The AI says it can't do the task, and why */
  | { t: 'cannot'; message: string }
  | { t: 'error'; message: string };

export type AskEvent =
  /** The project files the AI was given, and those it knows by name only */
  | { t: 'context'; included: string[]; omitted: string[] }
  | { t: 'delta'; text: string }
  | { t: 'done' }
  | { t: 'error'; message: string };

/** A file an agent changed; without texts when it isn't a text file */
export interface FileChange {
  path: string;
  kind: 'edited' | 'created' | 'deleted';
  before?: string;
  after?: string;
}

export interface AgentChatRequest {
  agent: string;
  model?: string;
  effort?: string;
  message: string;
  /** The conversation to continue */
  session?: string;
  /** The changes of the previous message were undone */
  undone?: boolean;
  /** The agent can read the files but not change them */
  answerOnly?: boolean;
  /** What the window shows but the agent's conversation hasn't seen, oldest first */
  earlier?: { question: string; answer: string }[];
  file?: string;
  main?: string;
  selection?: { text: string; fromLine: number; toLine: number };
  /** A passage selected in the PDF */
  pdf?: PdfPassage;
}

export type AgentChatEvent =
  | { t: 'run'; id: string }
  | { t: 'session'; id: string }
  | { t: 'delta'; text: string }
  | { t: 'tool'; name: string; file?: string }
  | { t: 'changes'; files: FileChange[] }
  | { t: 'done'; stopped?: boolean }
  | { t: 'error'; message: string };

export interface AiReview {
  summary: string;
  items: { severity: 'major' | 'minor' | 'suggestion'; area: string; message: string; quote: string; suggestion: string }[];
}

/** Reads an NDJSON stream event by event. */
async function* ndjson<T>(url: string, init: RequestInit, signal?: AbortSignal): AsyncGenerator<T> {
  const res = await fetch(url, { ...init, signal });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error ?? `HTTP ${res.status}`);
  }
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buf = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += value;
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) yield JSON.parse(line) as T;
      }
    }
    const tail = buf.trim();
    if (tail) yield JSON.parse(tail) as T;
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export interface UpdateStatus {
  /** git: run from the repository; release: the installed app; none: can't check */
  kind: 'git' | 'release' | 'none';
  /** A short commit id (git) or the version number */
  current: string;
  /** SynTeX's version number, also in a git checkout */
  version?: string;
  branch?: string;
  available: boolean;
  commits: { sha: string; subject: string }[];
  behind: number;
  latest?: string;
  url?: string;
  /** A newer release exists, but not yet for this platform */
  pending?: string;
  canApply: boolean;
  blockedBy?: string;
  error?: string;
  checkedAt: number;
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

/** A coding agent that runs in the terminal (Claude Code, Antigravity, …) */
export interface AgentModel {
  id: string;
  label: string;
  /** The effort levels this model takes, when the agent lists them per model */
  efforts?: string[];
}
export interface AgentInfo {
  id: string;
  name: string;
  /** For the per-problem button */
  short: string;
  /** Where to get it */
  site: string;
  installed: boolean;
  /** Effort levels it takes; empty when it has no such setting */
  efforts: string[];
  /** Suggested models */
  models: AgentModel[];
  /** It can list its own models (fetched with agentModels) */
  listsModels: boolean;
  /** Its model names can end in an effort level (`claude-opus-5-5-high`); such a name takes no effort */
  levelInName: boolean;
  /** Can work on the project from the AI assistant, without the terminal */
  chat: boolean;
}

export const api = {
  /** force: check again now instead of using the last answer (at most 10 minutes old) */
  updateStatus: (force = false) => req<UpdateStatus>(`/api/update${force ? '?force=1' : ''}`),
  applyUpdate: () => req<{ from: string; to: string }>('/api/update/apply', { method: 'POST' }),
  status: () =>
    req<{ tectonic: string | null; projectsDir: string; templates: { id: string; label: string }[] }>('/api/status'),
  createProject: (name: string, template: string) => req<{ name: string }>('/api/projects', json('POST', { name, template })),
  setMain: (project: string, main: string) => req<{ main: string }>(`${p(project)}/config`, json('PUT', { main })),
  createFile: (project: string, path: string, content = '') =>
    req<{ ok: true }>(`${p(project)}/file?path=${encodeURIComponent(path)}`, json('PUT', { content, create: true })),
  createFolder: (project: string, path: string) =>
    req<{ ok: true }>(`${p(project)}/folder?path=${encodeURIComponent(path)}`, { method: 'POST' }),
  /** An empty folder is removed; one with files goes to the project's .syntex/trash. */
  removeFolder: (project: string, path: string) =>
    req<{ ok: true; trashedAs?: string }>(`${p(project)}/folder?path=${encodeURIComponent(path)}`, { method: 'DELETE' }),
  /** Copies a file or a whole folder. */
  copy: (project: string, from: string, to: string) => req<{ ok: true }>(`${p(project)}/copy`, json('POST', { from, to })),
  downloadUrl: (project: string, path: string) => `${p(project)}/file?path=${encodeURIComponent(path)}&download=1`,
  rename: (project: string, from: string, to: string) => req<{ ok: true }>(`${p(project)}/rename`, json('POST', { from, to })),
  remove: (project: string, path: string) =>
    req<{ ok: true; trashedAs: string }>(`${p(project)}/file?path=${encodeURIComponent(path)}`, { method: 'DELETE' }),
  upload: (project: string, path: string, file: Blob) =>
    req<{ ok: true }>(`${p(project)}/upload?path=${encodeURIComponent(path)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: file,
    }),
  rawUrl: (project: string, path: string, version = 0) =>
    `${p(project)}/file?path=${encodeURIComponent(path)}&v=${version}`,
  doi: (doi: string, existingKeys: string[]) => req<DoiResult>('/api/doi', json('POST', { doi, existingKeys })),
  reference: (q: { doi?: string; title?: string }) =>
    req<RefDetails>(`/api/reference?${new URLSearchParams(Object.entries(q).filter(([, v]) => v) as [string, string][])}`),
  projects: () => req<ProjectInfo[]>('/api/projects'),
  linkFolder: (path: string) => req<{ name: string }>('/api/projects/link', json('POST', { path })),
  unlinkProject: (project: string) => req<{ ok: true }>(`${p(project)}/link`, { method: 'DELETE' }),
  /** Takes projects off the top bar's project menu; nothing is deleted */
  hideFromMenu: (names: string[]) => req<{ ok: true }>('/api/project-menu/hide', json('POST', { names })),
  markOpened: (project: string) => req<{ ok: true }>(`${p(project)}/opened`, { method: 'POST' }),
  renameProject: (project: string, name: string) => req<{ name: string }>(`${p(project)}/name`, json('PUT', { name })),
  duplicateProject: (project: string, name: string) => req<{ name: string }>(`${p(project)}/duplicate`, json('POST', { name })),
  /** A project in the projects folder goes to its .trash; an outside folder only leaves the list */
  removeProject: (project: string) => req<{ trashedTo?: string }>(p(project), { method: 'DELETE' }),
  journals: () => req<Journal[]>('/api/journals'),
  synctexForward: (project: string, main: string, file: string, line: number) =>
    req<{ boxes: { page: number; x: number; y: number; w: number; h: number }[] }>(
      `${p(project)}/synctex/forward?${new URLSearchParams({ main, file, line: String(line) })}`,
    ),
  synctexInverse: (project: string, main: string, page: number, x: number, y: number) =>
    req<{ result: { file: string; line: number } | null }>(
      `${p(project)}/synctex/inverse?${new URLSearchParams({ main, page: String(page), x: x.toFixed(2), y: y.toFixed(2) })}`,
    ),
  /** source: the word's language when known, else it is detected */
  dictionary: (word: string, source: string | null, target: string) =>
    req<WordLookup>(`/api/dictionary?${new URLSearchParams({ word, target, ...(source && { source }) })}`),
  aiWord: (word: string, context: string, target: string) =>
    req<WordExplanation>('/api/ai/word', json('POST', { word, context, target })),
  translateSettings: () => req<TranslateSettings>('/api/translate/settings'),
  setTranslateEmail: (email: string | null) => req<TranslateSettings>('/api/translate/settings', json('PUT', { email })),
  translate: (text: string, source: string | null, target: string) =>
    req<PassageTranslation>('/api/translate', json('POST', { text, source, target })),
  aiPassage: (text: string, target: string) => req<PassageExplanation>('/api/ai/passage', json('POST', { text, target })),
  aiStatus: () => req<AiStatus>('/api/ai/status'),
  aiSetModels: (models: Partial<Record<AiTask, string>>) =>
    req<{ models: Record<AiTask, string> }>('/api/ai/models', json('PUT', models)),
  aiSetRoute: (slot: AiSlot, route: AiRoute) =>
    req<{ routes: Record<AiSlot, AiRoute> }>('/api/ai/routes', json('PUT', { slot, route })),
  aiSetKey: (provider: AiProvider, key: string | null) =>
    req<{ providers: Record<AiProvider, AiSource> }>('/api/ai/key', json('PUT', { provider, key })),
  setOpenAlexKey: (key: string | null) => req<{ source: AiStatus['openAlex'] }>('/api/literature/key', json('PUT', { key })),
  aiFix: (body: { path: string; content: string; diagnostics: Diagnostic[]; log?: string }) =>
    req<{ explanation: string; edits: FixEdit[] }>('/api/ai/fix', json('POST', body)),
  aiRewrite: (
    body: {
      text: string;
      action: RewriteAction;
      instruction?: string;
      before?: string;
      after?: string;
      /** With a custom instruction, the AI also reads this project's text files */
      project?: string;
      /** The file the selection is in */
      file?: string;
    },
    signal?: AbortSignal,
  ) => ndjson<RewriteEvent>('/api/ai/rewrite', json('POST', body), signal),
  /** A question about the project; the AI reads its files (as saved on disk) and changes nothing. */
  aiAsk: (
    body: { project: string; file?: string; question: string; history?: { question: string; answer: string }[]; selection?: string; pdf?: PdfPassage },
    signal?: AbortSignal,
  ) => ndjson<AskEvent>('/api/ai/ask', json('POST', body), signal),
  /** A coding agent works on the project's files; leaving the page stops it. */
  agentChat: (project: string, body: AgentChatRequest, signal?: AbortSignal) =>
    ndjson<AgentChatEvent>(`${p(project)}/ai/agent`, json('POST', body), signal),
  agentStop: (project: string) => req<{ ok: true }>(`${p(project)}/ai/agent/stop`, json('POST', {})),
  agentUndo: (project: string, run: string) =>
    req<{ undone: string[]; skipped: string[] }>(`${p(project)}/ai/agent/undo`, json('POST', { run })),
  aiReview: (project: string, main: string, journal: string) =>
    req<AiReview>(`${p(project)}/ai/review`, json('POST', { main, journal })),
  convertPreview: (project: string, main: string, journal: string, options: ConvertOptions) =>
    req<ConvertPreview>(`${p(project)}/convert/preview`, json('POST', { main, journal, options })),
  convert: (project: string, main: string, journal: string, options: ConvertOptions, overwrite: boolean, target: ConvertTarget) =>
    req<{ project?: string; file?: string }>(
      `${p(project)}/convert`,
      json('POST', { main, journal, options, overwrite, target: target.kind, file: target.kind === 'file' ? target.file : undefined }),
    ),
  agents: () => req<{ agents: AgentInfo[] }>('/api/agents').then((r) => r.agents),
  agentModels: (id: string) => req<{ models: AgentModel[] }>(`/api/agents/${encodeURIComponent(id)}/models`).then((r) => r.models),
  files: (project: string) =>
    req<{ files: FileEntry[]; folders?: string[]; main: string | null; dir?: string }>(`${p(project)}/files`),
  read: (project: string, path: string) =>
    req<{ content: string }>(`${p(project)}/file?path=${encodeURIComponent(path)}`).then((r) => r.content),
  /** With ifMatch (SHA-1 of the text expected on disk), fails with ChangedOnDisk if the file changed. */
  write: async (project: string, path: string, content: string, ifMatch?: string) => {
    const res = await fetch(`${p(project)}/file?path=${encodeURIComponent(path)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content, ...(ifMatch ? { ifMatch } : {}) }),
    });
    const body = await res.json().catch(() => ({}));
    if (res.status === 409 && body.changed) throw new ChangedOnDisk(body.error);
    if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
    return body as { ok: true };
  },
  compile: (project: string, main: string) =>
    req<CompileResult>(`${p(project)}/compile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ main }),
    }),
  history: (project: string, path: string) =>
    req<{ versions: FileVersion[] }>(`${p(project)}/history?path=${encodeURIComponent(path)}`).then((r) => r.versions),
  historyVersion: (project: string, path: string, id: string) =>
    req<{ content: string }>(`${p(project)}/history/version?${new URLSearchParams({ path, id })}`).then((r) => r.content),
  saveVersion: (project: string, path: string, content: string, kind: 'manual' | 'restore' | 'conflict' | 'replace') =>
    req<{ id: string | null }>(`${p(project)}/history?path=${encodeURIComponent(path)}`, json('POST', { content, kind })),
  googleStatus: () => req<GoogleStatus>('/api/google/status'),
  googleSaveClient: (client: { clientId: string; clientSecret: string }) =>
    req<{ ok: true }>('/api/google/client', json('PUT', client)),
  googleConnect: () => req<{ url: string }>('/api/google/connect', json('POST', {})),
  googleDisconnect: () => req<{ ok: true }>('/api/google/disconnect', json('POST', {})),
  syncStatus: (project: string) => req<SyncStatus>(`${p(project)}/sync`),
  syncNow: (project: string) => req<SyncStatus>(`${p(project)}/sync`, json('POST', {})),
  setPresence: (project: string, file: string | null, line: number | null) =>
    req<{ ok: true }>(`${p(project)}/presence`, json('POST', { file, line })),
  shareToDrive: (project: string) => req<{ folderUrl: string }>(`${p(project)}/gdrive/share`, json('POST', {})),
  unlinkDrive: (project: string) => req<{ ok: true }>(`${p(project)}/gdrive`, { method: 'DELETE' }),
  backupStatus: () => req<BackupStatus>('/api/gdrive/backup'),
  setAutoBackup: (auto: boolean) => req<BackupStatus>('/api/gdrive/backup', json('PUT', { auto })),
  runBackup: () => req<BackupStatus>('/api/gdrive/backup/run', json('POST', {})),
  skipBackup: (project: string) => req<BackupStatus>(`${p(project)}/gdrive/skip`, json('POST', {})),
  driveProjects: () => req<{ projects: DriveProject[] }>('/api/gdrive/projects').then((r) => r.projects),
  /** Folders in My Drive ("root"), shared with me ("shared") or inside a folder */
  driveFolders: (where: string) => req<{ folders: DriveFolder[] }>(`/api/gdrive/folders?in=${encodeURIComponent(where)}`).then((r) => r.folders),
  joinFromDrive: (folder: string, target?: string) => req<{ name: string }>('/api/gdrive/join', json('POST', { folder, target })),
  /** Copies the compiled PDF into the project folder; returns its name there */
  savePdf: (project: string, main: string) => req<{ path: string; full: string }>(`${p(project)}/pdf/save`, json('POST', { main })),
  notes: (project: string) => req<{ events: NoteEvent[] }>(`${p(project)}/notes`).then((r) => r.events),
  addNote: (project: string, event: NewNoteEvent) => req<NoteEvent>(`${p(project)}/notes`, json('POST', event)),
  citations: (project: string, main: string) => req<CitationState>(`${p(project)}/citations?main=${encodeURIComponent(main)}`),
  /** Keeps the text read from a PDF of the project */
  keepSourceText: (project: string, pdf: { path: string; size: number; mtime: number }, pages: string[]) =>
    req<SourcePdf>(`${p(project)}/citations/text`, json('PUT', { path: pdf.path, size: pdf.size, mtime: pdf.mtime, pages })),
  /** null: none of the PDFs is this source; undefined: find it by itself again */
  chooseSourcePdf: (project: string, key: string, path: string | null | undefined) => req<{ ok: true }>(`${p(project)}/citations/pdf`, json('PUT', { key, path })),
  /** Checks a source where it's cited; a null result: no readable PDF and no abstract */
  checkCitation: (
    project: string,
    body: { work: CitedWork; places: { sentence: string; before: string; after: string }[]; pdf: string | null },
    signal?: AbortSignal,
  ) => req<{ result: SourceResult | null }>(`${p(project)}/citations/check`, { ...json('POST', body), signal }),
  checkClaims: (project: string, main: string, sentences: string[], signal?: AbortSignal) =>
    req<{ result: Claims }>(`${p(project)}/citations/claims`, { ...json('POST', { main, sentences }), signal }).then((r) => r.result),
  markFine: (project: string, sentence: string, fine: boolean) => req<{ ok: true }>(`${p(project)}/citations/fine`, json('PUT', { sentence, fine })),
  response: (project: string) => req<{ state: ResponseState | null }>(`${p(project)}/response`).then((r) => r.state),
  saveResponse: (project: string, state: ResponseState) => req<{ ok: true }>(`${p(project)}/response`, json('PUT', { state })),
  splitComments: (project: string, text: string, signal?: AbortSignal) =>
    req<{ result: RefereeComment[] }>(`${p(project)}/response/split`, { ...json('POST', { text }), signal }).then((r) => r.result),
  paperChanges: (project: string, main: string, against: { time: number } | { file: string }) =>
    req<{ changes: PaperChange[] }>(`${p(project)}/response/changes`, json('POST', { main, ...against })).then((r) => r.changes),
  draftReplies: (project: string, main: string, comments: RefereeComment[], changes: PaperChange[], signal?: AbortSignal) =>
    req<{ result: DraftReply[] }>(`${p(project)}/response/draft`, { ...json('POST', { main, comments, changes }), signal }).then((r) => r.result),
  makeLetter: (project: string, main: string, items: (RefereeComment & { reply: string; changes: string[] })[], changes: PaperChange[]) =>
    req<{ path: string; plain: boolean; problem: string | null }>(`${p(project)}/response/letter`, json('POST', { main, items, changes })),
  checkReference: (entry: Record<'type' | 'doi' | 'eprint' | 'title' | 'author' | 'year' | 'journal' | 'volume' | 'pages', string>, signal?: AbortSignal) =>
    req<{ found: boolean; issues: OnlineIssue[] }>('/api/literature/check', { ...json('POST', entry), signal }),
  checkNumbers: (project: string, documents: string[], signal?: AbortSignal) =>
    req<{ result: NumberIssue[] }>(`${p(project)}/numbers`, { ...json('POST', { documents }), signal }).then((r) => r.result),
  suggestSources: (
    project: string,
    body: {
      place: { sentence: string; before: string; after: string };
      key: string;
      now: { title: string; reason: string } | null;
      cited: string[];
      own: CitedWork[];
    },
    signal?: AbortSignal,
  ) => req<{ result: { needs: string; candidates: SourceCandidate[] } }>(`${p(project)}/citations/suggest`, { ...json('POST', body), signal }).then((r) => r.result),
  judgeSource: (
    project: string,
    body: { work: CitedWork; place: { sentence: string; before: string; after: string }; pdf?: string | null; pages?: string[] | null },
    signal?: AbortSignal,
  ) => req<{ result: (CitationResult & { basis: 'pdf' | 'abstract' }) | null }>(`${p(project)}/citations/judge`, { ...json('POST', body), signal }).then((r) => r.result),
  /** A free PDF of a paper, or null when there's none */
  openPdf: async (work: { doi: string | null; eprint: string | null; title: string }, skip: string[], signal?: AbortSignal): Promise<{ data: ArrayBuffer; url: string } | null> => {
    const res = await fetch('/api/literature/pdf', { ...json('POST', { ...work, skip }), signal });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${res.status}`);
    return { data: await res.arrayBuffer(), url: res.headers.get('X-Pdf-Url') ?? '' };
  },
  submissionCheck: (project: string, main: string, options: PackageOptions) =>
    req<PackagePlan>(`${p(project)}/submission/check`, json('POST', { main, options })),
  createSubmission: (project: string, main: string, options: PackageOptions) =>
    req<PackageResult>(`${p(project)}/submission`, json('POST', { main, options })),
  changePoints: (project: string, main: string) =>
    req<{ points: ChangePoint[] }>(`${p(project)}/changes?main=${encodeURIComponent(main)}`).then((r) => r.points),
  makeChanges: (project: string, main: string, against: { time: number } | { file: string }) =>
    req<ChangesResult>(`${p(project)}/changes`, json('POST', { main, ...against })),
  paperpalStatus: () => req<PaperpalStatus>('/api/paperpal/status'),
  paperpalConnect: () => req<{ url: string }>('/api/paperpal/connect', { method: 'POST' }),
  paperpalDisconnect: () => req<{ ok: true }>('/api/paperpal/disconnect', { method: 'POST' }),
  paperpalRun: (project: string, main: string) => req<{ run: PaperpalRun | null }>(`${p(project)}/paperpal?main=${encodeURIComponent(main)}`),
  /** Sends the compiled PDF to Paperpal and starts the checks */
  paperpalStart: (project: string, main: string, checks: PaperpalCheckKey[]) => req<PaperpalRun>(`${p(project)}/paperpal`, json('POST', { main, checks })),
  pdfUrl: (project: string, main: string, version: number) =>
    `${p(project)}/pdf?main=${encodeURIComponent(main)}&v=${version}`,
};
