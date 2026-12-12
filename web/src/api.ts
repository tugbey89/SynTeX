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

export const api = {
  status: () => req<{ tectonic: string | null; projectsDir: string }>('/api/status'),
  projects: () => req<string[]>('/api/projects'),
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
