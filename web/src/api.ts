export interface FileEntry {
  path: string;
  type: 'text' | 'binary';
  size: number;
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
  options: ('tocImage' | 'removeHeadings')[];
  sources: string[];
}

export interface ConvertOptions {
  tocImage?: string;
  removeHeadings?: boolean;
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
  projects: () => req<string[]>('/api/projects'),
  journals: () => req<Journal[]>('/api/journals'),
  convertPreview: (project: string, main: string, journal: string, options: ConvertOptions) =>
    req<ConvertPreview>(`${p(project)}/convert/preview`, json('POST', { main, journal, options })),
  convert: (project: string, main: string, journal: string, options: ConvertOptions, overwrite: boolean) =>
    req<{ project: string }>(`${p(project)}/convert`, json('POST', { main, journal, options, overwrite })),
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
  pdfUrl: (project: string, main: string, version: number) =>
    `${p(project)}/pdf?main=${encodeURIComponent(main)}&v=${version}`,
};
