// A small client for the Drive v3 and Docs v1 REST APIs: only what sync needs.
import { HttpError } from '../paths.ts';
import { NO_DRIVE_ACCESS, accessToken } from './auth.ts';
import { DOC_MIME, FOLDER_MIME, endpoints } from './config.ts';
import type { DocsDocument, DocsRequest } from './doctext.ts';

export interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  parents?: string[];
  trashed?: boolean;
  /** Increases with every change to the file on Drive */
  version?: string;
  md5Checksum?: string;
  size?: string;
  modifiedTime?: string;
}

export const FILE_FIELDS = 'id,name,mimeType,parents,trashed,version,md5Checksum,size,modifiedTime';

/** An error from Google's API, with its HTTP status. */
export class GoogleApiError extends HttpError {
  constructor(status: number, message: string, public reason?: string) {
    super(status, message);
  }
}

/** Network failures (offline) are told apart from Google's answers. */
export class OfflineError extends Error {}

type Init = { method?: string; body?: BodyInit; headers?: Record<string, string>; json?: unknown };

async function call(url: string, init: Init = {}, raw = false): Promise<Response> {
  const token = await accessToken();
  const headers: Record<string, string> = { Authorization: `Bearer ${token}`, ...init.headers };
  let body = init.body;
  if (init.json !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(init.json);
  }
  let res: Response;
  try {
    res = await fetch(url, { method: init.method ?? 'GET', headers, body });
  } catch (e) {
    throw new OfflineError(`Can't reach Google: ${(e as Error).message}`);
  }
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: { message?: string; errors?: { reason?: string }[]; status?: string } };
    const reason = data.error?.errors?.[0]?.reason ?? data.error?.status;
    if (res.status === 403 && (reason === 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' || /insufficient authentication scopes/i.test(data.error?.message ?? ''))) {
      throw new GoogleApiError(403, NO_DRIVE_ACCESS, reason);
    }
    throw new GoogleApiError(res.status, `Google: ${data.error?.message ?? `HTTP ${res.status}`}`, reason);
  }
  if (raw) return res;
  return res;
}

async function callJson<T>(url: string, init: Init = {}): Promise<T> {
  const res = await call(url, init);
  return (await res.json()) as T;
}

const q = (params: Record<string, string>) => new URLSearchParams(params).toString();
const quote = (s: string) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

// --- Drive ------------------------------------------------------------------

export async function getFile(id: string): Promise<DriveFile> {
  return callJson<DriveFile>(`${endpoints().drive}/files/${encodeURIComponent(id)}?${q({ fields: FILE_FIELDS, supportsAllDrives: 'true' })}`);
}

/** All files and folders (not trashed) directly inside any of the given folders. */
export async function listChildren(folderIds: string[]): Promise<DriveFile[]> {
  const out: DriveFile[] = [];
  // Keep the query short: a few dozen folders per request.
  for (let i = 0; i < folderIds.length; i += 30) {
    const parents = folderIds.slice(i, i + 30).map((id) => `${quote(id)} in parents`).join(' or ');
    let pageToken: string | undefined;
    do {
      const r = await callJson<{ files: DriveFile[]; nextPageToken?: string }>(
        `${endpoints().drive}/files?${q({
          q: `(${parents}) and trashed = false`,
          fields: `nextPageToken,files(${FILE_FIELDS})`,
          pageSize: '1000',
          supportsAllDrives: 'true',
          includeItemsFromAllDrives: 'true',
          ...(pageToken ? { pageToken } : {}),
        })}`,
      );
      out.push(...r.files);
      pageToken = r.nextPageToken;
    } while (pageToken);
  }
  return out;
}

/** Files (not trashed) with this exact name, wherever they are; with drive.file, only those SynTeX can open. */
export async function findByName(name: string): Promise<DriveFile[]> {
  const out: DriveFile[] = [];
  let pageToken: string | undefined;
  do {
    const r = await callJson<{ files: DriveFile[]; nextPageToken?: string }>(
      `${endpoints().drive}/files?${q({
        q: `name = ${quote(name)} and trashed = false`,
        fields: `nextPageToken,files(${FILE_FIELDS})`,
        pageSize: '1000',
        supportsAllDrives: 'true',
        includeItemsFromAllDrives: 'true',
        ...(pageToken ? { pageToken } : {}),
      })}`,
    );
    out.push(...r.files);
    pageToken = r.nextPageToken;
  } while (pageToken);
  return out;
}

export async function createFolder(name: string, parent?: string): Promise<DriveFile> {
  return callJson<DriveFile>(`${endpoints().drive}/files?${q({ fields: FILE_FIELDS, supportsAllDrives: 'true' })}`, {
    method: 'POST',
    json: { name, mimeType: FOLDER_MIME, ...(parent ? { parents: [parent] } : {}) },
  });
}

/** Creates an empty Google Doc. */
export async function createDoc(name: string, parent: string): Promise<DriveFile> {
  return callJson<DriveFile>(`${endpoints().drive}/files?${q({ fields: FILE_FIELDS, supportsAllDrives: 'true' })}`, {
    method: 'POST',
    json: { name, mimeType: DOC_MIME, parents: [parent] },
  });
}

/** Uploads a new ordinary (binary) file. */
export async function uploadFile(name: string, parent: string, data: Buffer, mimeType = 'application/octet-stream'): Promise<DriveFile> {
  const boundary = `syntex${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
  const meta = JSON.stringify({ name, parents: [parent], mimeType });
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`),
    data,
    Buffer.from(`\r\n--${boundary}--`),
  ]);
  return callJson<DriveFile>(`${endpoints().upload}/files?${q({ uploadType: 'multipart', fields: FILE_FIELDS, supportsAllDrives: 'true' })}`, {
    method: 'POST',
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    body,
  });
}

/** Replaces an ordinary file's content. */
export async function updateFileContent(id: string, data: Buffer, mimeType = 'application/octet-stream'): Promise<DriveFile> {
  return callJson<DriveFile>(
    `${endpoints().upload}/files/${encodeURIComponent(id)}?${q({ uploadType: 'media', fields: FILE_FIELDS, supportsAllDrives: 'true' })}`,
    { method: 'PATCH', headers: { 'Content-Type': mimeType }, body: new Uint8Array(data) },
  );
}

export async function download(id: string): Promise<Buffer> {
  const res = await call(`${endpoints().drive}/files/${encodeURIComponent(id)}?${q({ alt: 'media', supportsAllDrives: 'true' })}`, {}, true);
  return Buffer.from(await res.arrayBuffer());
}

/** Renames and/or moves a file. */
export async function moveFile(id: string, name: string, addParent?: string, removeParent?: string): Promise<DriveFile> {
  return callJson<DriveFile>(
    `${endpoints().drive}/files/${encodeURIComponent(id)}?${q({
      fields: FILE_FIELDS,
      supportsAllDrives: 'true',
      ...(addParent && addParent !== removeParent ? { addParents: addParent, removeParents: removeParent ?? '' } : {}),
    })}`,
    { method: 'PATCH', json: { name } },
  );
}

/** A file's public custom properties (visible to every app that can open the file). */
export async function getProperties(id: string): Promise<Record<string, string>> {
  const r = await callJson<{ properties?: Record<string, string> }>(
    `${endpoints().drive}/files/${encodeURIComponent(id)}?${q({ fields: 'properties', supportsAllDrives: 'true' })}`,
  );
  return r.properties ?? {};
}

/**
 * Sets (or, with null, removes) some of a file's public custom properties; the others are kept.
 * Google allows 30 public properties a file and 124 bytes for a key and its value together.
 */
export async function setProperties(id: string, properties: Record<string, string | null>): Promise<void> {
  await call(`${endpoints().drive}/files/${encodeURIComponent(id)}?${q({ fields: 'id', supportsAllDrives: 'true' })}`, {
    method: 'PATCH',
    json: { properties },
  });
}

/** Moves a file to Drive's trash. SynTeX never deletes anything permanently on Drive. */
export async function trashFile(id: string): Promise<void> {
  await call(`${endpoints().drive}/files/${encodeURIComponent(id)}?${q({ supportsAllDrives: 'true' })}`, { method: 'PATCH', json: { trashed: true } });
}

// --- Docs -------------------------------------------------------------------

/** The parts of a Doc that readDoc uses: paragraphs' text runs, also inside tables. */
const PARAGRAPH = 'paragraph(elements(startIndex,endIndex,textRun(content)))';
export const DOC_FIELDS = `documentId,revisionId,body(content(startIndex,endIndex,${PARAGRAPH},table(tableRows(tableCells(content(startIndex,endIndex,${PARAGRAPH}))))))`;

export async function getDoc(id: string): Promise<DocsDocument> {
  return callJson<DocsDocument>(`${endpoints().docs}/documents/${encodeURIComponent(id)}?${q({ fields: DOC_FIELDS })}`);
}

/**
 * Applies requests to a Doc. With `targetRevisionId`, the indices refer to that revision and
 * Google merges the change with what others wrote since; it fails with 400 when that revision
 * is too old.
 */
export async function batchUpdate(id: string, requests: DocsRequest[], targetRevisionId?: string): Promise<string | undefined> {
  if (!requests.length) return targetRevisionId;
  const r = await callJson<{ writeControl?: { requiredRevisionId?: string } }>(`${endpoints().docs}/documents/${encodeURIComponent(id)}:batchUpdate`, {
    method: 'POST',
    json: { requests, ...(targetRevisionId ? { writeControl: { targetRevisionId } } : {}) },
  });
  return r.writeControl?.requiredRevisionId;
}

export const folderUrl = (id: string) => `https://drive.google.com/drive/folders/${id}`;
