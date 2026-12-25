// A small client for the Drive v3 REST API: only what sync needs.
import { HttpError } from '../paths.ts';
import { NO_DRIVE_ACCESS, OfflineError, accessToken, invalidateAccessToken, offline } from './auth.ts';
import { FOLDER_MIME, endpoints } from './config.ts';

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
  /** Public custom properties: every app that can open the file sees them */
  properties?: Record<string, string>;
  /** Private custom properties: seen only through the Google client that set them, which co-authors may not share */
  appProperties?: Record<string, string>;
  ownedByMe?: boolean;
  owners?: { displayName?: string; emailAddress?: string }[];
}

export const FILE_FIELDS = 'id,name,mimeType,parents,trashed,version,md5Checksum,size,modifiedTime,properties,appProperties';

/** An error from Google's API, with its HTTP status. */
export class GoogleApiError extends HttpError {
  constructor(status: number, message: string, public reason?: string) {
    super(status, message);
  }
}

export { OfflineError };

type Init = { method?: string; body?: BodyInit; headers?: Record<string, string>; json?: unknown; timeoutMs?: number };

/**
 * Without a limit a connection that died silently (the laptop slept, the Wi-Fi changed) would hold up
 * every later sync step. Covers the whole answer, its content too.
 */
const TIMEOUT_MS = 30_000;
/** Sending or fetching a file's content: at least 20 KB a second is expected. */
const transferMs = (bytes: number) => TIMEOUT_MS + bytes / 20;
const DOWNLOAD_MS = 10 * 60_000;

async function call(url: string, init: Init = {}, retried = false): Promise<Response> {
  const token = await accessToken();
  const headers: Record<string, string> = { Authorization: `Bearer ${token}`, ...init.headers };
  let body = init.body;
  if (init.json !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(init.json);
  }
  let res: Response;
  try {
    res = await fetch(url, { method: init.method ?? 'GET', headers, body, signal: AbortSignal.timeout(Math.ceil(init.timeoutMs ?? TIMEOUT_MS)) });
  } catch (e) {
    throw offline(e);
  }
  if (!res.ok) {
    if (res.status === 401 && !retried) {
      await res.body?.cancel().catch(() => {});
      invalidateAccessToken(token);
      return call(url, init, true);
    }
    const data = (await res.json().catch(() => ({}))) as { error?: { message?: string; errors?: { reason?: string }[]; status?: string } };
    const reason = data.error?.errors?.[0]?.reason ?? data.error?.status;
    if (res.status === 403 && (reason === 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' || /insufficient authentication scopes/i.test(data.error?.message ?? ''))) {
      throw new GoogleApiError(403, NO_DRIVE_ACCESS, reason);
    }
    throw new GoogleApiError(res.status, `Google: ${data.error?.message ?? `HTTP ${res.status}`}`, reason);
  }
  return res;
}

async function callJson<T>(url: string, init: Init = {}): Promise<T> {
  const res = await call(url, init);
  return (await content(() => res.json())) as T;
}

/** Reads an answer's content; a connection lost on the way is a network failure too. */
async function content<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (e) {
    throw offline(e);
  }
}

const q = (params: Record<string, string>) => new URLSearchParams(params).toString();
const quote = (s: string) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

// --- Drive ------------------------------------------------------------------

export async function getFile(id: string, fields = FILE_FIELDS): Promise<DriveFile> {
  return callJson<DriveFile>(`${endpoints().drive}/files/${encodeURIComponent(id)}?${q({ fields, supportsAllDrives: 'true' })}`);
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

/** Files matching a Drive search query (https://developers.google.com/drive/api/guides/search-files), every page. */
export async function search(query: string, fields = FILE_FIELDS, orderBy?: string): Promise<DriveFile[]> {
  const out: DriveFile[] = [];
  let pageToken: string | undefined;
  do {
    const r = await callJson<{ files: DriveFile[]; nextPageToken?: string }>(
      `${endpoints().drive}/files?${q({
        q: query,
        fields: `nextPageToken,files(${fields})`,
        pageSize: '1000',
        supportsAllDrives: 'true',
        includeItemsFromAllDrives: 'true',
        ...(orderBy ? { orderBy } : {}),
        ...(pageToken ? { pageToken } : {}),
      })}`,
    );
    out.push(...r.files);
    pageToken = r.nextPageToken;
  } while (pageToken);
  return out;
}

/** Files (not trashed) with this exact name, in this account's Drive or shared with it. */
export const findByName = (name: string) => search(`name = ${quote(name)} and trashed = false`);

/**
 * Folders to choose from: in My Drive's top level ("root"), shared with this account ("shared"),
 * or inside a folder (its id); sorted by name.
 */
export function listFolders(where: string): Promise<DriveFile[]> {
  const place = where === 'root' ? `'root' in parents` : where === 'shared' ? 'sharedWithMe' : `${quote(where)} in parents`;
  return search(
    `${place} and mimeType = '${FOLDER_MIME}' and trashed = false`,
    'id,name,mimeType,modifiedTime,ownedByMe,owners(displayName,emailAddress)',
    'name',
  );
}

/** Which of these folders hold a file with this name (directly). */
export async function foldersHolding(folderIds: string[], name: string): Promise<Set<string>> {
  const out = new Set<string>();
  for (let i = 0; i < folderIds.length; i += 30) {
    const parents = folderIds.slice(i, i + 30).map((id) => `${quote(id)} in parents`).join(' or ');
    for (const f of await search(`(${parents}) and name = ${quote(name)} and trashed = false`, 'id,parents')) {
      f.parents?.forEach((p) => out.add(p));
    }
  }
  return out;
}

export async function createFolder(name: string, parent?: string): Promise<DriveFile> {
  return callJson<DriveFile>(`${endpoints().drive}/files?${q({ fields: FILE_FIELDS, supportsAllDrives: 'true' })}`, {
    method: 'POST',
    json: { name, mimeType: FOLDER_MIME, ...(parent ? { parents: [parent] } : {}) },
  });
}

const multipart = (meta: unknown, data: Buffer, mimeType: string) => {
  const boundary = `syntex${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`),
    data,
    Buffer.from(`\r\n--${boundary}--`),
  ]);
  return { body, headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, timeoutMs: transferMs(body.length) };
};

/** Uploads a new ordinary file. */
export async function uploadFile(
  name: string,
  parent: string,
  data: Buffer,
  mimeType = 'application/octet-stream',
  appProperties?: Record<string, string>,
): Promise<DriveFile> {
  return callJson<DriveFile>(`${endpoints().upload}/files?${q({ uploadType: 'multipart', fields: FILE_FIELDS, supportsAllDrives: 'true' })}`, {
    method: 'POST',
    ...multipart({ name, parents: [parent], mimeType, ...(appProperties ? { appProperties } : {}) }, data, mimeType),
  });
}

/** Replaces an ordinary file's content, and sets (or, with null, removes) some of its custom properties at the same time. */
export async function updateFileContent(
  id: string,
  data: Buffer,
  mimeType = 'application/octet-stream',
  props?: { properties?: Record<string, string | null>; appProperties?: Record<string, string | null> },
): Promise<DriveFile> {
  const url = (type: string) =>
    `${endpoints().upload}/files/${encodeURIComponent(id)}?${q({ uploadType: type, fields: FILE_FIELDS, supportsAllDrives: 'true' })}`;
  if (props) return callJson<DriveFile>(url('multipart'), { method: 'PATCH', ...multipart({ ...props }, data, mimeType) });
  return callJson<DriveFile>(url('media'), { method: 'PATCH', headers: { 'Content-Type': mimeType }, body: new Uint8Array(data), timeoutMs: transferMs(data.length) });
}

/** A Google Doc's text (as plain text, for converting Docs earlier versions of SynTeX made). */
export async function exportText(id: string): Promise<string> {
  const res = await call(`${endpoints().drive}/files/${encodeURIComponent(id)}/export?${q({ mimeType: 'text/plain' })}`);
  return (await content(() => res.text())).replace(/^\ufeff/, '').replace(/\r\n/g, '\n');
}

export async function download(id: string): Promise<Buffer> {
  const res = await call(`${endpoints().drive}/files/${encodeURIComponent(id)}?${q({ alt: 'media', supportsAllDrives: 'true' })}`, { timeoutMs: DOWNLOAD_MS });
  return Buffer.from(await content(() => res.arrayBuffer()));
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
  const res = await call(`${endpoints().drive}/files/${encodeURIComponent(id)}?${q({ fields: 'id', supportsAllDrives: 'true' })}`, {
    method: 'PATCH',
    json: { properties },
  });
  await res.body?.cancel().catch(() => {});
}

/** Moves a file to Drive's trash. SynTeX never deletes anything permanently on Drive. */
export async function trashFile(id: string): Promise<void> {
  const res = await call(`${endpoints().drive}/files/${encodeURIComponent(id)}?${q({ supportsAllDrives: 'true' })}`, { method: 'PATCH', json: { trashed: true } });
  await res.body?.cancel().catch(() => {});
}

export const folderUrl = (id: string) => `https://drive.google.com/drive/folders/${id}`;
