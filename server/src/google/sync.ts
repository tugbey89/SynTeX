// Google Drive sync of a project: each text file is a Google Doc (plain text, one paragraph per
// line), other files are ordinary Drive files, subfolders are Drive folders.
//
// One engine runs per project while the project is open in SynTeX (the interface asks for the
// sync status every few seconds; an engine nobody asks about stops). All its work runs one step
// at a time:
//   - local: a text file that changed on disk and then stayed unchanged for SETTLE_MS is sent to
//     its Doc as small edits against the last synced text ("base"), with
//     writeControl.targetRevisionId = the base's revision, so Google merges them with what others
//     wrote since. The Doc is read back and, if it now differs (others' changes), written to disk.
//   - remote: every POLL_MS the project's Drive folders are listed (one request); Docs whose Drive
//     version changed are read and written to disk, or merged with unsent local changes.
//   - only if Google refuses the write (base revision too old) is the merge done here, three-way;
//     where both sides changed the same text, the local text is kept and the other version is
//     saved in the file's history as a "conflict" version. No version is ever silently lost.
//
// State lives in <project>/.syntex/gdrive.json. .syntex/ itself is never sent to Drive.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { merge3 } from '../../../shared/merge.ts';
import { keepOriginal, recordVersion } from '../history.ts';
import { linkFolder } from '../links.ts';
import { HttpError, PROJECTS_DIR, checkNewPath, isValidProjectName, safeJoin } from '../paths.ts';
import { NotConnected, account } from './auth.ts';
import { DOC_MIME, FOLDER_MIME } from './config.ts';
import { editRequests, initialRequests, newSmartCharacters, readDoc, type DocText, type Segment } from './doctext.ts';
import * as drive from './drive.ts';
import { GoogleApiError, OfflineError, type DriveFile } from './drive.ts';

/** Text files kept as Google Docs. */
export const DOC_EXT = /\.(tex|bib|sty|cls|bst|txt|md)$/i;
/** Larger text files are synced as ordinary files (a Doc holds about a million characters). */
const MAX_DOC_SIZE = 900_000;
const MAX_FILE_SIZE = 100 * 1024 * 1024;
const MAX_FILES = 2000;
const SKIP_DIRS = new Set(['node_modules', '__pycache__']);

export const MANIFEST_NAME = '.syntex-project.json';
export const PRESENCE_NAME = '.syntex-presence';

export const TICK_MS = 1000;
/** A local change is sent once the file has been unchanged this long. */
export const SETTLE_MS = 1500;
/** How often Drive is checked for others' changes. */
export const POLL_MS = Number(process.env.SYNTEX_GDRIVE_POLL_MS ?? 3000);
/** Presence is written at most this often, and at least every PRESENCE_KEEPALIVE_MS. */
const PRESENCE_MIN_MS = 5000;
const PRESENCE_KEEPALIVE_MS = 30_000;
/** Older presence records aren't shown. */
export const PRESENCE_STALE_MS = 60_000;
/** An engine nobody asked about for this long stops. */
const IDLE_STOP_MS = 90_000;

// --- State ----------------------------------------------------------------------

interface FileState {
  id: string;
  kind: 'doc' | 'bin';
  /** Drive folder holding the file */
  parent: string;
  /** Drive version last seen; undefined means "read the file on the next check". */
  version?: string;
  /** doc: last synced text (with \n line ends), its revision and index map */
  base?: string;
  rev?: string;
  segments?: Segment[];
  endIndex?: number;
  /** doc: the local file uses \r\n line ends */
  crlf?: boolean;
  /** bin: MD5 of the content last synced */
  md5?: string;
}

export interface SyncState {
  format: 1;
  folderId: string;
  manifestId?: string;
  presenceId?: string;
  /** Project-relative folder path ("" = the project folder) → Drive folder id */
  folders: Record<string, string>;
  files: Record<string, FileState>;
  /** This account's presence file */
  presenceFile?: string;
}

const stateFile = (dir: string) => join(dir, '.syntex', 'gdrive.json');

export function readState(dir: string): SyncState | null {
  try {
    const s = JSON.parse(readFileSync(stateFile(dir), 'utf8')) as SyncState;
    return s.format === 1 && s.folderId ? s : null;
  } catch {
    return null;
  }
}

async function writeState(dir: string, s: SyncState) {
  await mkdir(join(dir, '.syntex'), { recursive: true });
  const tmp = stateFile(dir) + '.tmp';
  await writeFile(tmp, JSON.stringify(s));
  await rename(tmp, stateFile(dir));
}

export const isLinkedToDrive = (dir: string) => existsSync(stateFile(dir));

// --- Helpers -----------------------------------------------------------------------

const md5 = (b: Buffer) => createHash('md5').update(b).digest('hex');
const toLF = (s: string) => s.replace(/\r\n/g, '\n');
const parentPath = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const baseName = (p: string) => p.slice(p.lastIndexOf('/') + 1);

const MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  svg: 'image/svg+xml',
  pdf: 'application/pdf',
  eps: 'application/postscript',
  json: 'application/json',
  csv: 'text/csv',
};
const mimeOf = (p: string) => MIME[p.slice(p.lastIndexOf('.') + 1).toLowerCase()] ?? 'application/octet-stream';

/** A Drive name that can be a local file or folder name. */
function usableName(name: string): boolean {
  if (!name || name.startsWith('.') || name.includes('/') || SKIP_DIRS.has(name)) return false;
  try {
    checkNewPath(name);
    return true;
  } catch {
    return false;
  }
}

interface LocalFile {
  full: string;
  mtime: number;
  size: number;
}

/** Files to sync: as in the file list (hidden files and folders, node_modules and .syntex/ are skipped). */
async function scanLocal(dir: string): Promise<Map<string, LocalFile>> {
  const out = new Map<string, LocalFile>();
  const walk = async (d: string) => {
    for (const e of await readdir(d, { withFileTypes: true })) {
      if (e.name.startsWith('.') || SKIP_DIRS.has(e.name)) continue;
      const full = join(d, e.name);
      if (e.isDirectory()) await walk(full);
      else if (e.isFile()) {
        if (out.size >= MAX_FILES) throw new HttpError(400, `More than ${MAX_FILES} files; this folder is too large to sync with Google Drive.`);
        const s = await stat(full);
        out.set(relative(dir, full).split(sep).join('/'), { full, mtime: s.mtimeMs, size: s.size });
      }
    }
  };
  await walk(dir);
  return out;
}

/** Reads a local text file with \n line ends; null if it's gone. */
function readText(full: string): { text: string; crlf: boolean } | null {
  try {
    const raw = readFileSync(full, 'utf8');
    return { text: toLF(raw), crlf: raw.includes('\r\n') };
  } catch {
    return null;
  }
}

/**
 * Writes text to a local file, but only if the file still holds `expected` (null: the file must
 * not exist). Reading, comparing and writing happen synchronously, so a save from the editor
 * (in this same process) can't slip in between. Returns whether the file was written.
 */
function writeTextIfUnchanged(full: string, expected: string | null, text: string, crlf: boolean): boolean {
  const now = existsSync(full) ? toLF(readFileSync(full, 'utf8')) : null;
  if (now !== expected) return false;
  if (now === text) return true;
  writeFileSync(full, crlf ? text.replace(/\n/g, '\r\n') : text, 'utf8');
  return true;
}

// --- Presence --------------------------------------------------------------------

export interface Presence {
  id: string;
  name: string;
  color: string;
  file: string | null;
  line: number | null;
  updatedAt: number;
}

/**
 * Presence is kept in the project folder's public properties, one per person, because every
 * member's SynTeX can open that folder; with drive.file access a record file one member's SynTeX
 * creates can't be opened by the others'. Key: PRESENCE_KEY + Google account id. Value:
 * "<seconds, base 36>|<line>|<name>|<file>", cut to Google's 124 bytes for key and value together.
 */
export const PRESENCE_KEY = 'syntex-here-';
const PROPERTY_BYTES = 124;
/** Others' presence properties older than this are removed when ours is written (Google allows 30). */
const PRESENCE_PRUNE_MS = 24 * 3600_000;

/** The longest prefix of `text` that fits in `bytes` bytes of UTF-8 (whole characters). */
function fitBytes(text: string, bytes: number): string {
  let out = '';
  let used = 0;
  for (const ch of text) {
    const n = Buffer.byteLength(ch);
    if (used + n > bytes) break;
    out += ch;
    used += n;
  }
  return out;
}

export function encodePresence(sub: string, name: string, file: string | null, line: number | null, at: number): [string, string] {
  const key = PRESENCE_KEY + sub;
  const head = `${Math.floor(at / 1000).toString(36)}|${line ?? ''}|`;
  const room = PROPERTY_BYTES - Buffer.byteLength(key) - Buffer.byteLength(head);
  const shortName = fitBytes(name.replace(/\|/g, '/'), Math.min(40, room));
  const rest = room - Buffer.byteLength(shortName) - 1;
  // A path that doesn't fit is left out rather than cut: a cut one would name a file that doesn't exist.
  const where = file && Buffer.byteLength(file) <= rest ? file : '';
  return [key, `${head}${shortName}|${where}`];
}

export function decodePresence(key: string, value: string): Presence | null {
  if (!key.startsWith(PRESENCE_KEY)) return null;
  const id = key.slice(PRESENCE_KEY.length);
  const [t, line, name, ...file] = value.split('|');
  const at = parseInt(t, 36) * 1000;
  if (!id || !Number.isFinite(at)) return null;
  const n = Number(line);
  return { id, name: name || '?', color: colorFor(id), file: file.join('|') || null, line: line && Number.isInteger(n) ? n : null, updatedAt: at };
}

const COLORS = ['#d1495b', '#00798c', '#edae49', '#66a182', '#8d6cab', '#e07a5f', '#3d5a80', '#c06c84'];
export const colorFor = (id: string) => COLORS[parseInt(createHash('sha1').update(id).digest('hex').slice(0, 6), 16) % COLORS.length];

// --- Status ---------------------------------------------------------------------

export interface Notice {
  id: number;
  level: 'info' | 'warning';
  text: string;
  path?: string;
}

export interface SyncStatus {
  linked: boolean;
  folderUrl?: string;
  state?: 'syncing' | 'synced' | 'offline' | 'error' | 'disconnected';
  lastSync?: number | null;
  pending?: number;
  error?: string | null;
  notices?: Notice[];
  presence?: Presence[];
  /** Files listed in the shared project that this account can't open yet (see "Grant access"). */
  needsAccess?: string[];
  /**
   * This account can't see the project's files at all, not even its file list: Google only lets
   * SynTeX open files the user picked, and picking a folder doesn't include what's inside.
   */
  cantSeeFiles?: boolean;
  /** The Drive folder to choose the missing files in (the nearest one this account can see). */
  needsAccessIn?: string | null;
  me?: string;
}

let noticeSeq = 0;

// --- Engine ---------------------------------------------------------------------

export class SyncEngine {
  state: SyncState;
  private timer: NodeJS.Timeout | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private busy = false;
  private lastPoll = 0;
  private lastAsked = Date.now();
  private seen = new Map<string, { mtime: number; size: number }>();
  private changedAt = new Map<string, number>();
  private newSince = new Map<string, number>();
  private missingSince = new Map<string, number>();
  /** Folder listing, kept to tell deletions from files we can't see */
  private status: Required<Omit<SyncStatus, 'linked' | 'folderUrl' | 'me'>> = {
    state: 'syncing',
    lastSync: null,
    pending: 0,
    error: null,
    notices: [],
    presence: [],
    needsAccess: [],
    cantSeeFiles: false,
    needsAccessIn: null,
  };
  private noticed = new Set<string>();
  private me: { sub: string; name: string } | null = null;
  private myPresence: { file: string | null; line: number | null } = { file: null, line: null };
  private presenceWritten = { at: 0, key: '' };
  private peers = new Map<string, { version?: string; data: Presence }>();
  private manifestVersion?: string;
  private manifestFiles: Record<string, string> = {};
  private manifestMain: string | null = null;
  private manifestDirty = false;
  private backoffUntil = 0;
  private savedState = '';
  private failures = 0;
  /** false for a background sync of a project nobody has open: co-authors don't see this person there */
  presenceOn = true;

  constructor(public readonly dir: string, state: SyncState) {
    this.state = state;
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.timer.unref();
    this.tick();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  get running() {
    return this.timer !== null;
  }

  /** Runs fn after the work already queued. */
  private run<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.chain.then(fn, fn);
    this.chain = p.catch(() => {});
    return p;
  }

  private tick() {
    if (Date.now() - this.lastAsked > IDLE_STOP_MS) {
      this.stop();
      engines.delete(this.dir);
      return;
    }
    if (this.busy || Date.now() < this.backoffUntil) return;
    this.busy = true;
    this.run(() => this.pass(false))
      .catch(() => {})
      .finally(() => (this.busy = false));
  }

  /** Sends every local change now and fetches others' changes (before compiling). */
  flush(): Promise<void> {
    return this.run(() => this.pass(true));
  }

  touch() {
    this.lastAsked = Date.now();
  }

  setPresence(file: string | null, line: number | null) {
    this.myPresence = { file, line };
    this.touch();
  }

  notice(level: Notice['level'], text: string, path?: string, once?: string) {
    if (once) {
      if (this.noticed.has(once)) return;
      this.noticed.add(once);
    }
    this.status.notices.push({ id: ++noticeSeq, level, text, path });
    if (this.status.notices.length > 50) this.status.notices.shift();
  }

  getStatus(): SyncStatus {
    this.touch();
    const now = Date.now();
    return {
      linked: true,
      folderUrl: drive.folderUrl(this.state.folderId),
      ...this.status,
      presence: [...this.peers.values()].map((p) => p.data).filter((p) => now - p.updatedAt < PRESENCE_STALE_MS),
      me: this.me?.sub,
    };
  }

  private async pass(force: boolean) {
    try {
      const acct = await account();
      if (!acct) throw new NotConnected();
      this.me = { sub: acct.sub, name: acct.name || acct.email };
      const local = await scanLocal(this.dir);
      await this.localPass(local, force);
      if (force || Date.now() - this.lastPoll >= POLL_MS) {
        await this.remotePass();
        this.lastPoll = Date.now();
      }
      await this.presencePass(force);
      if (this.manifestDirty) await this.writeManifest();
      this.status.pending = this.countPending(local);
      this.status.state = 'synced';
      this.status.error = null;
      this.status.lastSync = Date.now();
      this.failures = 0;
    } catch (e) {
      const err = e as Error;
      this.failures++;
      if (e instanceof NotConnected) {
        this.status.state = 'disconnected';
        this.status.error = err.message;
      } else if (e instanceof OfflineError) {
        this.status.state = 'offline';
        this.status.error = err.message;
      } else {
        this.status.state = 'error';
        this.status.error = err.message;
      }
      // Wait longer after repeated failures (rate limits, outages): up to a minute.
      this.backoffUntil = Date.now() + Math.min(60_000, 1000 * 2 ** Math.min(this.failures, 6));
      throw e;
    } finally {
      const json = JSON.stringify(this.state);
      if (json !== this.savedState) {
        await writeState(this.dir, this.state);
        this.savedState = json;
      }
    }
  }

  private countPending(local: Map<string, LocalFile>): number {
    let n = this.newSince.size + this.missingSince.size;
    for (const [p, f] of Object.entries(this.state.files)) {
      const l = local.get(p);
      if (!l || f.kind !== 'doc') continue;
      const t = readText(l.full);
      if (t && t.text !== f.base) n++;
    }
    return n;
  }

  // --- Local → Drive ------------------------------------------------------------

  private async localPass(local: Map<string, LocalFile>, force: boolean) {
    const now = Date.now();
    const ready = (since: number | undefined) => since !== undefined && (force || now - since >= SETTLE_MS);

    // Files that disappeared or appeared locally
    for (const p of Object.keys(this.state.files)) {
      if (local.has(p)) this.missingSince.delete(p);
      else if (!this.missingSince.has(p)) this.missingSince.set(p, now);
    }
    for (const [p, l] of local) {
      if (this.state.files[p]) {
        this.newSince.delete(p);
        continue;
      }
      const prev = this.seen.get(p);
      if (!this.newSince.has(p) || !prev || prev.mtime !== l.mtime || prev.size !== l.size) this.newSince.set(p, now);
      this.seen.set(p, { mtime: l.mtime, size: l.size });
    }

    // A missing file and a new file with the same content: a rename or move.
    for (const [from, since] of [...this.missingSince]) {
      if (!ready(since)) continue;
      const f = this.state.files[from];
      for (const [to, since2] of this.newSince) {
        if (!ready(since2)) continue;
        const l = local.get(to)!;
        const same =
          f.kind === 'doc' ? DOC_EXT.test(to) && readText(l.full)?.text === f.base : md5(await readFile(l.full)) === f.md5;
        if (!same) continue;
        await this.moveRemote(from, to);
        this.missingSince.delete(from);
        this.newSince.delete(to);
        break;
      }
    }

    // Deleted locally: to Drive's trash.
    for (const [p, since] of [...this.missingSince]) {
      if (!ready(since)) continue;
      const f = this.state.files[p];
      try {
        await drive.trashFile(f.id);
      } catch (e) {
        if (!(e instanceof GoogleApiError && (e.status === 404 || e.status === 403))) throw e;
      }
      delete this.state.files[p];
      delete this.manifestFiles[p];
      this.manifestDirty = true;
      this.missingSince.delete(p);
    }

    // New local files
    for (const [p, since] of [...this.newSince]) {
      if (!ready(since)) continue;
      const l = local.get(p);
      this.newSince.delete(p);
      if (!l) continue;
      if (l.size > MAX_FILE_SIZE) {
        this.notice('warning', `${p} is larger than 100 MB and isn't synced with Google Drive.`, p, `big:${p}`);
        continue;
      }
      await this.createRemote(p, l);
    }

    // Changed files
    for (const [p, f] of Object.entries(this.state.files)) {
      const l = local.get(p);
      if (!l) continue;
      const prev = this.seen.get(p);
      if (!prev || prev.mtime !== l.mtime || prev.size !== l.size) {
        this.changedAt.set(p, now);
        this.seen.set(p, { mtime: l.mtime, size: l.size });
        if (!prev) this.changedAt.set(p, 0); // first look since start: check right away
      }
      if (!ready(this.changedAt.get(p))) continue;
      this.changedAt.delete(p);
      if (f.kind === 'doc') {
        const t = readText(l.full);
        if (!t) continue;
        f.crlf = t.crlf;
        if (t.text !== f.base) await this.pushDoc(p, f, t.text);
      } else {
        const data = await readFile(l.full).catch(() => null);
        if (!data) continue;
        const sum = md5(data);
        if (sum !== f.md5) {
          const r = await drive.updateFileContent(f.id, data, mimeOf(p));
          f.md5 = r.md5Checksum ?? sum;
          f.version = r.version;
        }
      }
    }
  }

  /** Makes sure the Drive folders for a path exist; returns the innermost one's id. */
  private async ensureFolder(path: string): Promise<string> {
    if (path in this.state.folders) return this.state.folders[path];
    const parent = await this.ensureFolder(parentPath(path));
    const f = await drive.createFolder(baseName(path), parent);
    this.state.folders[path] = f.id;
    return f.id;
  }

  /** Uploads a local file that isn't on Drive yet. */
  async createRemote(p: string, l: LocalFile) {
    const parent = await this.ensureFolder(parentPath(p));
    const name = baseName(p);
    if (DOC_EXT.test(p) && l.size <= MAX_DOC_SIZE) {
      const t = readText(l.full);
      if (!t) return;
      const file = await drive.createDoc(name, parent);
      await drive.batchUpdate(file.id, initialRequests(t.text));
      const d = readDoc(await drive.getDoc(file.id));
      this.state.files[p] = { id: file.id, kind: 'doc', parent, crlf: t.crlf, ...this.docFields(d) };
      // Docs may have dropped characters it doesn't accept; keep the file as the Doc has it.
      if (d.text !== t.text) writeTextIfUnchanged(l.full, t.text, d.text, t.crlf);
    } else {
      const data = await readFile(l.full);
      const file = await drive.uploadFile(name, parent, data, mimeOf(p));
      this.state.files[p] = { id: file.id, kind: 'bin', parent, md5: file.md5Checksum ?? md5(data), version: file.version };
    }
    this.seen.set(p, { mtime: l.mtime, size: l.size });
    this.manifestFiles[p] = this.state.files[p].id;
    this.manifestDirty = true;
  }

  private async moveRemote(from: string, to: string) {
    const f = this.state.files[from];
    const parent = await this.ensureFolder(parentPath(to));
    await drive.moveFile(f.id, baseName(to), parent, f.parent);
    f.parent = parent;
    delete this.state.files[from];
    this.state.files[to] = f;
    this.seen.delete(from);
    delete this.manifestFiles[from];
    this.manifestFiles[to] = f.id;
    this.manifestDirty = true;
  }

  private docFields(d: DocText): Pick<FileState, 'base' | 'rev' | 'segments' | 'endIndex' | 'version'> {
    return { base: d.text, rev: d.revisionId, segments: d.segments, endIndex: d.endIndex, version: undefined };
  }

  /**
   * Sends local text to the Doc as edits against the base revision; Google merges them with
   * others' changes. The merged text is written back to disk if the file hasn't changed meanwhile.
   */
  private async pushDoc(p: string, f: FileState, local: string) {
    const base: DocText = { text: f.base ?? '', revisionId: f.rev ?? '', segments: f.segments ?? [], endIndex: f.endIndex ?? 1 };
    try {
      await drive.batchUpdate(f.id, editRequests(base, local), base.revisionId || undefined);
    } catch (e) {
      if (!(e instanceof GoogleApiError && e.status === 400)) throw e;
      // The base revision is too old for Google to merge against: merge here, three-way.
      const remote = readDoc(await drive.getDoc(f.id));
      const m = merge3(base.text, local, remote.text);
      if (m.conflicts) await this.keepConflict(p, remote.text, m.conflicts);
      await drive.batchUpdate(f.id, editRequests(remote, m.text), remote.revisionId);
    }
    const d = readDoc(await drive.getDoc(f.id));
    Object.assign(f, this.docFields(d));
    if (d.text !== local) await this.writeLocal(p, f, local, d.text);
  }

  /** Writes text that came from Drive to disk, if the file still holds `expected`. */
  private async writeLocal(p: string, f: FileState, expected: string | null, text: string): Promise<boolean> {
    const full = safeJoin(this.dir, p);
    await mkdir(dirname(full), { recursive: true });
    if (expected !== null) await keepOriginal(this.dir, p, full).catch(() => {});
    const ok = writeTextIfUnchanged(full, expected, text, !!f.crlf);
    if (ok) {
      // Don't send this write back as a local change.
      const s = statSync(full);
      this.seen.set(p, { mtime: s.mtimeMs, size: s.size });
      this.changedAt.delete(p);
      await recordVersion(this.dir, p, text).catch(() => {});
    } else {
      // The file changed meanwhile (the user is typing): it's checked again as a local change.
      this.changedAt.set(p, 0);
    }
    return ok;
  }

  /** Keeps the other side of a conflict in the file's history and tells the user. */
  private async keepConflict(p: string, text: string, count: number) {
    await recordVersion(this.dir, p, text, 'conflict').catch(() => {});
    this.notice(
      'warning',
      `${p}: ${count === 1 ? 'a change' : `${count} changes`} from Google Drive overlapped with yours. Your text was kept; the other version is saved in the file's History as "sync conflict".`,
      p,
    );
  }

  // --- Drive → local -------------------------------------------------------------

  /** Lists the project on Drive and brings others' changes here (also downloads everything on joining). */
  async remotePass() {
    const s = this.state;
    // List all known folders (and the presence folder); new subfolders are listed in the same pass.
    const listing = new Map<string, DriveFile>();
    const listed = new Set<string>();
    let toList = [...new Set(Object.values(s.folders))];
    if (s.presenceId) toList.push(s.presenceId);
    for (let depth = 0; toList.length && depth < 20; depth++) {
      const children = await drive.listChildren(toList);
      toList.forEach((id) => listed.add(id));
      const next: string[] = [];
      for (const c of children) {
        listing.set(c.id, c);
        if (c.mimeType === FOLDER_MIME && !listed.has(c.id)) next.push(c.id);
      }
      toList = next;
    }

    // Folder paths
    const folderPath = new Map<string, string>([[s.folderId, '']]);
    const pathOf = (id: string, seen = new Set<string>()): string | null => {
      if (folderPath.has(id)) return folderPath.get(id)!;
      const f = listing.get(id);
      if (!f || f.mimeType !== FOLDER_MIME || seen.has(id) || !usableName(f.name)) return null;
      seen.add(id);
      const parent = f.parents?.map((pid) => pathOf(pid, seen)).find((x) => x !== null);
      if (parent === undefined || parent === null) return null;
      const p = parent ? `${parent}/${f.name}` : f.name;
      folderPath.set(id, p);
      return p;
    };
    const folders: Record<string, string> = { '': s.folderId };
    for (const f of listing.values()) {
      if (f.mimeType !== FOLDER_MIME) continue;
      const p = pathOf(f.id);
      if (p !== null && !(p in folders)) folders[p] = f.id;
    }
    s.folders = folders;

    // Files and their paths; the manifest and presence records are handled separately.
    let manifestSeen = false;
    const remote = new Map<string, { path: string; file: DriveFile }>();
    const byPath = new Map<string, string>();
    for (const f of listing.values()) {
      if (f.mimeType === FOLDER_MIME) continue;
      if (f.parents?.includes(s.presenceId ?? '\0')) {
        await this.readPeer(f);
        continue;
      }
      if (f.parents?.includes(s.folderId) && f.name === MANIFEST_NAME) {
        manifestSeen = true;
        if (!s.manifestId) s.manifestId = f.id;
        if (f.id === s.manifestId && f.version !== this.manifestVersion) await this.readManifest(f);
        continue;
      }
      if (!usableName(f.name)) continue;
      const parent = f.parents?.map((pid) => folderPath.get(pid)).find((x) => x !== undefined);
      if (parent === undefined) continue;
      if (f.mimeType.startsWith('application/vnd.google-apps.') && f.mimeType !== DOC_MIME) continue; // Sheets, shortcuts…
      if (f.mimeType === DOC_MIME && !DOC_EXT.test(f.name)) continue; // a Doc that isn't a project file
      const path = parent ? `${parent}/${f.name}` : f.name;
      if (byPath.has(path)) {
        this.notice('warning', `Google Drive has two files named ${path}; only the first is synced. Rename or remove the other in Drive.`, path, `dup:${path}`);
        continue;
      }
      byPath.set(path, f.id);
      remote.set(f.id, { path, file: f });
    }

    await this.readPresence();

    const tracked = new Map(Object.entries(s.files).map(([p, f]) => [f.id, p]));

    // Gone from the listing: deleted, moved out of the project, or no longer shared.
    for (const [id, p] of tracked) {
      if (remote.has(id)) continue;
      let gone = false;
      try {
        const f = await drive.getFile(id);
        gone = !!f.trashed || !f.parents?.some((pid) => folderPath.has(pid));
      } catch (e) {
        if (e instanceof GoogleApiError && (e.status === 404 || e.status === 403)) gone = true;
        else throw e;
      }
      if (gone) await this.removeLocal(p, 'was deleted on Google Drive');
    }

    // Renamed or moved on Drive
    for (const [id, { path }] of remote) {
      const from = tracked.get(id);
      if (from === undefined || from === path) continue;
      const src = safeJoin(this.dir, from);
      const dst = safeJoin(this.dir, path);
      if (s.files[path] || existsSync(dst)) {
        this.notice('warning', `${from} was renamed to ${path} on Google Drive, but that file already exists here.`, from, `ren:${id}:${path}`);
        continue;
      }
      if (existsSync(src)) {
        await mkdir(dirname(dst), { recursive: true });
        await rename(src, dst);
      }
      s.files[path] = s.files[from];
      s.files[path].parent = remote.get(id)!.file.parents?.[0] ?? s.files[path].parent;
      delete s.files[from];
      this.seen.delete(from);
      this.missingSince.delete(from);
      this.notice('info', `${from} was renamed to ${path} on Google Drive.`, path);
    }

    // New or changed on Drive
    for (const [id, { path, file }] of remote) {
      const f = s.files[path];
      if (f && f.id !== id) continue; // another file is synced at this path
      if (!f) {
        await this.adoptRemote(path, file);
        continue;
      }
      if (f.kind === 'doc') {
        if (file.version !== undefined && file.version === f.version) continue;
        const d = readDoc(await drive.getDoc(id));
        if (d.text !== f.base) await this.pullDoc(path, f, d);
        else Object.assign(f, this.docFields(d));
        f.version = file.version;
      } else if (file.md5Checksum && file.md5Checksum !== f.md5) {
        await this.pullBinary(path, f, file);
      }
    }

    // Files in the shared project this account can't open (drive.file access): ask for access.
    const visible = new Set([...remote.keys(), ...Object.values(s.files).map((f) => f.id)]);
    this.status.needsAccess = Object.entries(this.manifestFiles)
      .filter(([, id]) => !visible.has(id))
      .map(([p]) => p)
      .sort();
    this.status.cantSeeFiles = !manifestSeen;
    this.status.needsAccessIn = this.status.cantSeeFiles ? s.folderId : this.folderToChooseIn(this.status.needsAccess[0]);
    if (manifestSeen) await this.adoptMain();
  }

  /** The nearest folder of `path` this account can see, to choose the file (or its folder) in. */
  private folderToChooseIn(path: string | undefined): string | null {
    if (path === undefined) return null;
    let dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
    while (dir && !(dir in this.state.folders)) dir = dir.includes('/') ? dir.slice(0, dir.lastIndexOf('/')) : '';
    return this.state.folders[dir] ?? this.state.folderId;
  }

  /**
   * Sets the main file from the shared project's file list, once this account can open it, if
   * none is set here yet (joining couldn't when the files weren't visible then).
   */
  private async adoptMain() {
    const main = this.manifestMain;
    const config = join(this.dir, '.syntex', 'config.json');
    if (!main || !this.state.files[main] || existsSync(config)) return;
    await mkdir(join(this.dir, '.syntex'), { recursive: true });
    await writeFile(config, JSON.stringify({ main }, null, 2));
  }

  /** A file that's on Drive but not synced here yet. */
  private async adoptRemote(path: string, file: DriveFile) {
    const full = safeJoin(this.dir, path);
    await mkdir(dirname(full), { recursive: true });
    const parent = file.parents?.[0] ?? this.state.folderId;
    if (file.mimeType === DOC_MIME) {
      const d = readDoc(await drive.getDoc(file.id));
      const local = existsSync(full) ? readText(full) : null;
      if (local && local.text !== d.text) {
        // Created on both sides: Drive's file wins, the local text is kept in History.
        await keepOriginal(this.dir, path, full).catch(() => {});
        await this.keepConflict(path, local.text, 1);
      }
      if (local) writeFileSync(full, local.crlf ? d.text.replace(/\n/g, '\r\n') : d.text, 'utf8');
      else writeTextIfUnchanged(full, null, d.text, false);
      this.state.files[path] = { id: file.id, kind: 'doc', parent, crlf: !!local?.crlf, ...this.docFields(d), version: file.version };
    } else {
      if (Number(file.size ?? 0) > MAX_FILE_SIZE) {
        this.notice('warning', `${path} on Google Drive is larger than 100 MB and isn't downloaded.`, path, `bigr:${path}`);
        return;
      }
      const data = await drive.download(file.id);
      if (existsSync(full) && md5(await readFile(full)) !== md5(data)) await this.toTrash(path);
      await writeFile(full, data);
      this.state.files[path] = { id: file.id, kind: 'bin', parent, md5: file.md5Checksum ?? md5(data), version: file.version };
    }
    const s = statSync(full);
    this.seen.set(path, { mtime: s.mtimeMs, size: s.size });
    this.newSince.delete(path);
    this.manifestFiles[path] = file.id;
  }

  /** Others changed a Doc: write it to disk, or let Google merge it with unsent local changes. */
  private async pullDoc(p: string, f: FileState, remote: DocText) {
    const full = safeJoin(this.dir, p);
    const local = readText(full);
    const smart = newSmartCharacters(f.base ?? '', remote.text);
    if (smart.length) {
      this.notice(
        'warning',
        `${p}: typographic quotes, dashes or "…" arrived from Google Docs on line${smart.length > 1 ? 's' : ''} ${smart.slice(0, 8).join(', ')}. If they came from Docs' automatic substitutions they may break LaTeX; check them (they weren't changed).`,
        p,
      );
    }
    if (!local) return; // deleted locally; handled as a local deletion
    if (local.text === f.base) {
      if (await this.writeLocal(p, f, local.text, remote.text)) Object.assign(f, this.docFields(remote));
    } else {
      // Unsent local changes: send them against the old base; Google merges both.
      await this.pushDoc(p, f, local.text);
    }
  }

  private async pullBinary(p: string, f: FileState, file: DriveFile) {
    const full = safeJoin(this.dir, p);
    const local = existsSync(full) ? md5(await readFile(full)) : null;
    if (local && local !== f.md5) {
      // Changed on both sides: Drive's version wins, the local one goes to .syntex/trash.
      await this.toTrash(p);
      this.notice('warning', `${p} changed both here and on Google Drive. Drive's version was kept; yours is in the project's .syntex/trash folder.`, p);
    }
    const data = await drive.download(file.id);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, data);
    const s = statSync(full);
    this.seen.set(p, { mtime: s.mtimeMs, size: s.size });
    f.md5 = file.md5Checksum ?? md5(data);
    f.version = file.version;
  }

  /** Moves a local file to .syntex/trash (never deleted permanently). */
  private async toTrash(p: string) {
    const full = safeJoin(this.dir, p);
    if (!existsSync(full)) return;
    const trash = join(this.dir, '.syntex', 'trash');
    await mkdir(trash, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    await rename(full, join(trash, `${stamp}_${p.replace(/[\\/]/g, '__')}`));
  }

  private async removeLocal(p: string, why: string) {
    const f = this.state.files[p];
    const full = safeJoin(this.dir, p);
    if (f?.kind === 'doc') {
      const t = readText(full);
      if (t && t.text !== f.base) await recordVersion(this.dir, p, t.text, 'conflict').catch(() => {});
    }
    await this.toTrash(p);
    delete this.state.files[p];
    delete this.manifestFiles[p];
    this.seen.delete(p);
    this.missingSince.delete(p);
    this.notice('info', `${p} ${why}; the local copy was moved to the project's .syntex/trash folder.`, p);
  }

  // --- Manifest ------------------------------------------------------------------

  private async readManifest(f: DriveFile) {
    try {
      const m = JSON.parse((await drive.download(f.id)).toString('utf8')) as Manifest;
      this.manifestFiles = { ...(m.files ?? {}) };
      this.manifestMain = typeof m.main === 'string' ? m.main : null;
      for (const [p, file] of Object.entries(this.state.files)) this.manifestFiles[p] = file.id;
      if (m.presenceFolderId && !this.state.presenceId) this.state.presenceId = m.presenceFolderId;
      this.manifestVersion = f.version;
    } catch (e) {
      if (e instanceof OfflineError) throw e;
      /* an unreadable manifest only costs the "can't open" list */
    }
  }

  /** Updates the manifest's file list with this side's changes (read, change, write). */
  private async writeManifest() {
    const s = this.state;
    if (!s.manifestId) return;
    let m: Manifest = { format: 1, files: {} };
    try {
      m = JSON.parse((await drive.download(s.manifestId)).toString('utf8')) as Manifest;
    } catch (e) {
      if (e instanceof OfflineError) throw e;
    }
    const files: Record<string, string> = {};
    const ours = new Set(Object.values(s.files).map((f) => f.id));
    // Keep entries others added that we can't see; drop ones for ids we track under another path.
    for (const [p, id] of Object.entries(m.files ?? {})) if (!ours.has(id) && this.manifestFiles[p] === id) files[p] = id;
    for (const [p, f] of Object.entries(s.files)) files[p] = f.id;
    const next = { ...m, format: 1, files, presenceFolderId: s.presenceId };
    const r = await drive.updateFileContent(s.manifestId, Buffer.from(JSON.stringify(next, null, 2)), 'application/json');
    this.manifestVersion = r.version;
    this.manifestFiles = files;
    this.manifestDirty = false;
  }

  // --- Presence -----------------------------------------------------------------

  private async readPeer(f: DriveFile) {
    const id = f.name.replace(/\.json$/, '');
    if (id === this.me?.sub || !f.name.endsWith('.json')) return;
    const known = this.peers.get(id);
    if (known && known.version === f.version) return;
    try {
      const d = JSON.parse((await drive.download(f.id)).toString('utf8')) as Partial<Presence>;
      this.peers.set(id, {
        version: f.version,
        data: {
          id,
          name: String(d.name ?? '?').slice(0, 80),
          color: typeof d.color === 'string' && /^#[0-9a-f]{6}$/i.test(d.color) ? d.color : colorFor(id),
          file: typeof d.file === 'string' ? d.file : null,
          line: Number.isInteger(d.line) ? (d.line as number) : null,
          updatedAt: Number(d.updatedAt) || 0,
        },
      });
    } catch (e) {
      if (e instanceof OfflineError) throw e;
    }
  }

  /** Others' presence, from the project folder's properties. */
  private async readPresence() {
    let props: Record<string, string>;
    try {
      props = await drive.getProperties(this.state.folderId);
    } catch (e) {
      if (e instanceof GoogleApiError && (e.status === 403 || e.status === 404)) return;
      throw e;
    }
    for (const [k, v] of Object.entries(props)) {
      const p = decodePresence(k, v);
      if (!p || p.id === this.me?.sub) continue;
      const known = this.peers.get(p.id);
      if (!known || known.data.updatedAt <= p.updatedAt) this.peers.set(p.id, { data: p });
    }
  }

  private async presencePass(force: boolean) {
    const s = this.state;
    if (!this.me || !this.presenceOn) return;
    const key = JSON.stringify(this.myPresence);
    const since = Date.now() - this.presenceWritten.at;
    const changed = key !== this.presenceWritten.key;
    if (!(changed ? force || since >= PRESENCE_MIN_MS : since >= PRESENCE_KEEPALIVE_MS)) return;
    const now = Date.now();
    const [k, v] = encodePresence(this.me.sub, this.me.name, this.myPresence.file, this.myPresence.line, now);
    const update: Record<string, string | null> = { [k]: v };
    // Make room: people who haven't been here for a day.
    for (const [id, p] of this.peers) {
      if (now - p.data.updatedAt > PRESENCE_PRUNE_MS) {
        update[PRESENCE_KEY + id] = null;
        this.peers.delete(id);
      }
    }
    try {
      await drive.setProperties(s.folderId, update);
    } catch (e) {
      // Without write access to the folder, others just don't see this person here.
      if (!(e instanceof GoogleApiError && (e.status === 403 || e.status === 404))) throw e;
    }
    this.presenceWritten = { at: now, key };
  }
}

interface Manifest {
  format: 1;
  app?: string;
  main?: string | null;
  presenceFolderId?: string;
  files?: Record<string, string>;
}

// --- Engines per project -----------------------------------------------------------

const engines = new Map<string, SyncEngine>();

/** The running engine for a project folder linked to Drive (started if needed); null if not linked. */
export function engineFor(dir: string): SyncEngine | null {
  let e = engines.get(dir);
  if (!e) {
    const state = readState(dir);
    if (!state) return null;
    e = new SyncEngine(dir, state);
    engines.set(dir, e);
  }
  e.presenceOn = true;
  e.touch();
  e.start();
  return e;
}

/**
 * One sync pass for a linked project that isn't open (it isn't kept running and doesn't show
 * this person as present). Does nothing for one that's syncing already.
 */
export async function syncInBackground(dir: string): Promise<void> {
  let e = engines.get(dir);
  if (e?.running) return;
  if (!e) {
    const state = readState(dir);
    if (!state) return;
    e = new SyncEngine(dir, state);
    e.presenceOn = false;
    engines.set(dir, e);
  }
  await e.flush();
}

/** Sends every project's pending changes (before quitting); gives up after `timeoutMs`. */
export async function flushAllEngines(timeoutMs = 10_000): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    Promise.allSettled([...engines.values()].map((e) => e.flush())),
    new Promise((r) => (timer = setTimeout(r, timeoutMs))),
  ]);
  clearTimeout(timer);
}

export function stopEngine(dir: string) {
  engines.get(dir)?.stop();
  engines.delete(dir);
}

export function stopAllEngines() {
  for (const e of engines.values()) e.stop();
  engines.clear();
}

export function syncStatus(dir: string): SyncStatus {
  const e = engineFor(dir);
  return e ? e.getStatus() : { linked: false };
}

/** Before compiling: sends pending changes and fetches others' (gives up after `timeoutMs`). */
export async function flushBeforeCompile(dir: string, timeoutMs = 10_000): Promise<string | null> {
  const e = engineFor(dir);
  if (!e) return null;
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      e.flush(),
      new Promise((_, reject) => (timer = setTimeout(() => reject(new Error('Google Drive didn\'t answer in time')), timeoutMs))),
    ]);
    return null;
  } catch (err) {
    return `Compiled without syncing with Google Drive first: ${(err as Error).message}`;
  } finally {
    clearTimeout(timer);
  }
}

// --- Share / join / unlink ---------------------------------------------------------

/** Creates the project's Drive folder and uploads every file. Returns the folder's address. */
export async function shareProject(name: string, dir: string, main: string | null): Promise<{ folderUrl: string }> {
  if (readState(dir)) throw new HttpError(409, 'This project is already shared with Google Drive.');
  const acct = await account();
  if (!acct) throw new NotConnected();
  const root = await drive.createFolder(`SynTeX – ${name}`);
  try {
    const presence = await drive.createFolder(PRESENCE_NAME, root.id);
    const state: SyncState = { format: 1, folderId: root.id, presenceId: presence.id, folders: { '': root.id }, files: {} };
    const engine = new SyncEngine(dir, state);
    const local = await scanLocal(dir);
    for (const [p, l] of local) {
      if (l.size > MAX_FILE_SIZE) continue;
      await engine.createRemote(p, l);
    }
    const manifest: Manifest = {
      format: 1,
      app: 'SynTeX',
      main,
      presenceFolderId: presence.id,
      files: Object.fromEntries(Object.entries(state.files).map(([p, f]) => [p, f.id])),
    };
    const m = await drive.uploadFile(MANIFEST_NAME, root.id, Buffer.from(JSON.stringify(manifest, null, 2)), 'application/json');
    state.manifestId = m.id;
    await writeState(dir, state);
  } catch (e) {
    await drive.trashFile(root.id).catch(() => {});
    throw e;
  }
  return { folderUrl: drive.folderUrl(root.id) };
}

/**
 * Downloads a shared project's Drive folder into a local folder and links it. `target`: an empty
 * (or missing) folder's absolute path; without it a new folder is made in the projects folder.
 * Returns the project's name.
 */
export async function joinProject(folderId: string, target?: string): Promise<string> {
  const acct = await account();
  if (!acct) throw new NotConnected();
  const id = parseFolderId(folderId);
  let root: DriveFile;
  try {
    root = await drive.getFile(id);
  } catch (e) {
    if (e instanceof GoogleApiError && (e.status === 404 || e.status === 403)) {
      throw new HttpError(404, 'SynTeX can\'t open this folder. Choose it with "Choose from Google Drive" so Google lets SynTeX use it.');
    }
    throw e;
  }
  if (root.mimeType !== FOLDER_MIME) throw new HttpError(400, 'This is a file, not a folder; choose the project\'s folder.');

  let dir: string;
  if (target) {
    dir = resolve(target);
    if (existsSync(dir) && (await readdir(dir)).some((n) => !n.startsWith('.'))) {
      throw new HttpError(409, 'The chosen folder isn\'t empty; choose an empty folder or let SynTeX make one.');
    }
  } else {
    const base = root.name.replace(/^SynTeX\s*[–-]\s*/, '').replace(/[^\p{L}\p{N} ._-]/gu, '-').replace(/^[^\p{L}\p{N}]+/u, '').replace(/[-. ]+$/u, '').slice(0, 70) || 'shared';
    let name = base;
    for (let i = 2; existsSync(join(PROJECTS_DIR, name)); i++) name = `${base}-${i}`;
    if (!isValidProjectName(name)) throw new HttpError(400, `Couldn't make a project name from "${root.name}"`);
    dir = join(PROJECTS_DIR, name);
  }
  await mkdir(dir, { recursive: true });

  const state: SyncState = { format: 1, folderId: id, folders: { '': id }, files: {} };
  const engine = new SyncEngine(dir, state);
  // The first remote pass downloads everything.
  await engine.remotePass();
  // Main file from the manifest
  let main: string | null = null;
  if (state.manifestId) {
    try {
      const m = JSON.parse((await drive.download(state.manifestId)).toString('utf8')) as Manifest;
      main = typeof m.main === 'string' && state.files[m.main] ? m.main : null;
      if (m.presenceFolderId) state.presenceId = m.presenceFolderId;
    } catch {
      /* no main file then */
    }
  }
  if (main) {
    await mkdir(join(dir, '.syntex'), { recursive: true });
    await writeFile(join(dir, '.syntex', 'config.json'), JSON.stringify({ main }, null, 2));
  }
  await writeState(dir, state);

  // Returns the folder's name for a folder in the projects folder, else adds it as an outside folder.
  return linkFolder(dir);
}

/** Accepts a folder id or a Drive folder address. */
export function parseFolderId(input: string): string {
  const s = (input ?? '').trim();
  const m = /\/folders\/([A-Za-z0-9_-]{10,})/.exec(s) ?? /[?&]id=([A-Za-z0-9_-]{10,})/.exec(s);
  const id = m ? m[1] : s;
  if (!/^[A-Za-z0-9_-]{10,}$/.test(id)) throw new HttpError(400, 'Not a Google Drive folder link or id');
  return id;
}

/** Stops syncing; the local files stay. */
export async function unlinkDrive(dir: string) {
  stopEngine(dir);
  await rm(stateFile(dir), { force: true });
}
