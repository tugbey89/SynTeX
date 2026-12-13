export interface ProjectInfo {
  name: string;
  path: string;
  /** A folder outside the projects folder, added with "Open folder". */
  linked: boolean;
  missing?: boolean;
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
}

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
  kind: 'auto' | 'manual' | 'original' | 'restore';
  time: number;
  size: number;
  lines: number;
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
  outputExists: boolean;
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

export interface AiStatus {
  providers: Record<AiProvider, AiSource>;
  models: Record<AiTask, string>;
  catalog: AiModel[];
  defaultModel: string;
}

export interface FixEdit {
  startLine: number;
  endLine: number;
  original: string;
  replacement: string;
}

export type RewriteAction = 'polish' | 'grammar' | 'shorten' | 'translate' | 'custom';

export type RewriteEvent =
  | { t: 'delta'; text: string }
  | { t: 'done'; text: string; warnings: string[] }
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
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

export const api = {
  status: () =>
    req<{ tectonic: string | null; projectsDir: string; templates: { id: string; label: string }[] }>('/api/status'),
  createProject: (name: string, template: string) => req<{ name: string }>('/api/projects', json('POST', { name, template })),
  setMain: (project: string, main: string) => req<{ main: string }>(`${p(project)}/config`, json('PUT', { main })),
  createFile: (project: string, path: string, content = '') =>
    req<{ ok: true }>(`${p(project)}/file?path=${encodeURIComponent(path)}`, json('PUT', { content, create: true })),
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
  projects: () => req<ProjectInfo[]>('/api/projects'),
  linkFolder: (path: string) => req<{ name: string }>('/api/projects/link', json('POST', { path })),
  unlinkProject: (project: string) => req<{ ok: true }>(`${p(project)}/link`, { method: 'DELETE' }),
  journals: () => req<Journal[]>('/api/journals'),
  synctexForward: (project: string, main: string, file: string, line: number) =>
    req<{ boxes: { page: number; x: number; y: number; w: number; h: number }[] }>(
      `${p(project)}/synctex/forward?${new URLSearchParams({ main, file, line: String(line) })}`,
    ),
  synctexInverse: (project: string, main: string, page: number, x: number, y: number) =>
    req<{ result: { file: string; line: number } | null }>(
      `${p(project)}/synctex/inverse?${new URLSearchParams({ main, page: String(page), x: x.toFixed(2), y: y.toFixed(2) })}`,
    ),
  aiStatus: () => req<AiStatus>('/api/ai/status'),
  aiSetModels: (models: Partial<Record<AiTask, string>>) =>
    req<{ models: Record<AiTask, string> }>('/api/ai/models', json('PUT', models)),
  aiSetKey: (provider: AiProvider, key: string | null) =>
    req<{ providers: Record<AiProvider, AiSource> }>('/api/ai/key', json('PUT', { provider, key })),
  aiFix: (body: { path: string; content: string; diagnostics: Diagnostic[]; log?: string }) =>
    req<{ explanation: string; edits: FixEdit[] }>('/api/ai/fix', json('POST', body)),
  aiRewrite: (
    body: { text: string; action: RewriteAction; instruction?: string; before?: string; after?: string },
    signal?: AbortSignal,
  ) => ndjson<RewriteEvent>('/api/ai/rewrite', json('POST', body), signal),
  aiReview: (project: string, main: string, journal: string) =>
    req<AiReview>(`${p(project)}/ai/review`, json('POST', { main, journal })),
  convertPreview: (project: string, main: string, journal: string, options: ConvertOptions) =>
    req<ConvertPreview>(`${p(project)}/convert/preview`, json('POST', { main, journal, options })),
  convert: (project: string, main: string, journal: string, options: ConvertOptions, overwrite: boolean) =>
    req<{ project: string }>(`${p(project)}/convert`, json('POST', { main, journal, options, overwrite })),
  claudeCode: () => req<{ installed: boolean }>('/api/claude-code'),
  files: (project: string) => req<{ files: FileEntry[]; main: string | null }>(`${p(project)}/files`),
  read: (project: string, path: string) =>
    req<{ content: string }>(`${p(project)}/file?path=${encodeURIComponent(path)}`).then((r) => r.content),
  write: (project: string, path: string, content: string) =>
    req<{ ok: true }>(`${p(project)}/file?path=${encodeURIComponent(path)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content }),
    }),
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
  saveVersion: (project: string, path: string, content: string, kind: 'manual' | 'restore') =>
    req<{ id: string | null }>(`${p(project)}/history?path=${encodeURIComponent(path)}`, json('POST', { content, kind })),
  pdfUrl: (project: string, main: string, version: number) =>
    `${p(project)}/pdf?main=${encodeURIComponent(main)}&v=${version}`,
};
