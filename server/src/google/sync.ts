// Google Drive sync of a project: every file is an ordinary Drive file (text files stay plain
// text, so Drive holds the real .tex), subfolders are Drive folders.
//
// One engine runs per project while the project is open in SynTeX (the interface asks for the
// sync status every few seconds; an engine nobody asks about stops). All its work runs one step
// at a time:
//   - local: a file that changed on disk and then stayed unchanged for SETTLE_MS is sent to Drive.
//     A text file is first compared with Drive's copy: if others changed it since the last synced
//     text ("base"), their changes and the local ones are merged three-way and the result is sent
//     and written to disk. Where both changed the same words, the local text is kept and the other
//     version is saved in the file's History as a "conflict" version. No version is silently lost.
//   - remote: every POLL_MS the project's Drive folders are listed (one request per folder level);
//     files whose content changed are downloaded and merged the same way.
//   - Two uploads a moment apart can't both see each other. So every text upload records which
//     content it was built on (an app property); a client whose upload was replaced by one built on
//     the content before it merges its own change back in.
//   - Earlier versions of SynTeX kept text files as Google Docs. A Doc found in a project is
//     converted once: its text goes to a plain file of the same name, and the Doc to Drive's trash.
//
// State lives in <project>/.syntex/gdrive.json. .syntex/ itself is never sent to Drive.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { merge3 } from '../../../shared/merge.ts';
import { NOTES_DIR } from '../../../shared/notes.ts';
import { keepOriginal, recordVersion } from '../history.ts';
import { writeJson } from '../jsonFile.ts';
import { linkFolder } from '../links.ts';
import { HttpError, PROJECTS_DIR, checkNewPath, isPortableProjectName, isValidProjectName, readLinks, safeJoin, samePath } from '../paths.ts';
import { decodeText, usesCRLF, writeTextFile } from '../text.ts';
import { NEEDS_WHOLE_DRIVE, NotConnected, account } from './auth.ts';
import { DOC_MIME, FOLDER_MIME } from './config.ts';
import * as drive from './drive.ts';
import { GoogleApiError, OfflineError, type DriveFile } from './drive.ts';

/** Text files: merged line by line when two people change them. */
export const TEXT_EXT = /\.(tex|bib|sty|cls|bst|txt|md)$/i;
/** Larger text files are synced whole, like figures. */
const MAX_TEXT_SIZE = 5_000_000;
const TEXT_MIME = 'text/plain';
/**
 * Public property on a text file, set with each upload: `<MD5 of the content it was built on>><MD5 of
 * the content uploaded>`. Public, so that co-authors using their own Google clients see it; with the
 * second MD5, so that it isn't taken for a later upload's by a program that doesn't set it.
 */
export const EDIT_PROP = 'syntexEdit';
/** SynTeX 0.4.2 and earlier: only the first MD5, in a property private to the Google client. */
export const OLD_BASE_PROP = 'syntexBase';
const MAX_FILE_SIZE = 100 * 1024 * 1024;
const MAX_FILES = 2000;
const SKIP_DIRS = new Set(['node_modules', '__pycache__']);
/** Hidden files and folders stay here, except the co-authors' notes */
const isHidden = (name: string) => name.startsWith('.') && name !== NOTES_DIR;

export const MANIFEST_NAME = '.syntex-project.json';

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
  /** doc: a Google Doc from an earlier version of SynTeX, converted on the next pass */
  kind: 'text' | 'bin' | 'doc';
  /** Drive folder holding the file */
  parent: string;
  /** Drive version last seen */
  version?: string;
  /** MD5 of the content on Drive when last synced; undefined: download it on the next check */
  md5?: string;
  /** text: last synced text (with \n line ends) */
  base?: string;
  /** text: the local file uses \r\n line ends */
  crlf?: boolean;
  /** text, after an upload: the content it was built on, kept until the next download */
  prevBase?: string;
  prevMd5?: string;
}

const STATE_KEYS = ['id', 'kind', 'parent', 'version', 'md5', 'base', 'crlf', 'prevBase', 'prevMd5'] as const satisfies readonly (keyof FileState)[];

export interface SyncState {
  format: 1;
  folderId: string;
  manifestId?: string;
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
  await writeJson(stateFile(dir), s, 0o644);
}

export const isLinkedToDrive = (dir: string) => existsSync(stateFile(dir));

// --- Helpers -----------------------------------------------------------------------

const md5 = (b: Buffer) => createHash('md5').update(b).digest('hex');
/** Unlike the editor's, this leaves a lone \r alone: only what the user changes is sent. */
const toLF = (s: string) => s.replace(/\r\n/g, '\n');
/** Errors that pass by themselves: no connection, signed out, Google busy or asking to slow down */
const passing = (e: unknown) =>
  e instanceof OfflineError || e instanceof NotConnected || (e instanceof GoogleApiError && (e.status === 401 || e.status === 429 || e.status >= 500 || /rateLimitExceeded/i.test(e.reason ?? '')));
/** The MD5 of the content that a file's present content was built on, if the upload said so */
const builtOn = (f: DriveFile): string | undefined => {
  const [base, own] = (f.properties?.[EDIT_PROP] ?? '').split('>');
  return own && own === f.md5Checksum ? base : f.appProperties?.[OLD_BASE_PROP];
};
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
  if (!name || isHidden(name) || name.includes('/') || SKIP_DIRS.has(name)) return false;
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

/** Files to sync: as in the file list (hidden files and folders, node_modules and .syntex/ are skipped), and the notes. */
async function scanLocal(dir: string): Promise<Map<string, LocalFile>> {
  let count = 0;
  // Runs every second, so each folder's files are looked at together rather than one after another.
  const walk = async (d: string, isRoot = false): Promise<[string, LocalFile][]> => {
    let rawEntries;
    try {
      rawEntries = await readdir(d, { withFileTypes: true });
    } catch (e) {
      if (isRoot) throw e;
      return [];
    }
    const entries = rawEntries.filter((e) => !isHidden(e.name) && !SKIP_DIRS.has(e.name));
    const files = entries.filter((e) => e.isFile()).map((e) => join(d, e.name));
    count += files.length;
    if (count > MAX_FILES) throw new HttpError(400, `More than ${MAX_FILES} files; this folder is too large to sync with Google Drive.`);
    const [found, inside] = await Promise.all([
      Promise.all(
        files.map(async (full): Promise<[string, LocalFile] | null> => {
          const s = await stat(full).catch(() => null);
          if (!s) return null;
          return [relative(dir, full).split(sep).join('/'), { full, mtime: s.mtimeMs, size: s.size }];
        }),
      ),
      Promise.all(entries.filter((e) => e.isDirectory()).map((e) => walk(join(d, e.name)))),
    ]);
    return [...found.filter((x): x is [string, LocalFile] => x !== null), ...inside.flat()];
  };
  return new Map(await walk(dir, true));
}

/** Reads a local text file with \n line ends; null if it's gone. */
function readText(full: string): { text: string; crlf: boolean } | null {
  try {
    // Not UTF-8 (an old Windows editor's file): decoded, so its letters reach Drive whole
    const raw = decodeText(readFileSync(full));
    return { text: toLF(raw), crlf: usesCRLF(raw) };
  } catch {
    return null;
  }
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
 * Presence is kept in the project folder's public properties, one per person: one small request
 * reads everyone's, and nothing is added to the folder. Key: PRESENCE_KEY + Google account id. Value:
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
  private status: Required<Omit<SyncStatus, 'linked' | 'folderUrl' | 'me'>> = {
    state: 'syncing',
    lastSync: null,
    pending: 0,
    error: null,
    notices: [],
    presence: [],
  };
  private noticed = new Set<string>();
  private me: { sub: string; name: string } | null = null;
  private myPresence: { file: string | null; line: number | null } = { file: null, line: null };
  private presenceWritten = { at: 0, key: '' };
  private peers = new Map<string, { data: Presence }>();
  private manifestVersion?: string;
  private manifestMain: string | null = null;
  /** Left-over Docs (already converted) this engine tried to move to Drive's trash */
  private leftoverTried = new Set<string>();
  private backoffUntil = 0;
  /** The state as last written, to write it only when it changed */
  private saved: { rest: string; files: Map<string, FileState> } | null = null;
  private failures = 0;
  private closed = false;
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

  /**
   * Stops for good, before the project's folder moves or its link is removed. Waits for the step
   * under way (at most `timeoutMs`), which still notes what it sent; after that nothing is written.
   */
  async close(timeoutMs = 10_000) {
    this.stop();
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([this.chain, new Promise((r) => (timer = setTimeout(r, timeoutMs)))]);
    clearTimeout(timer);
    this.closed = true;
  }

  /** Writes the state if it changed. The texts in it are compared as they are, not turned into JSON on every pass. */
  private async saveState() {
    if (this.closed) return;
    const { files, ...other } = this.state;
    const rest = JSON.stringify(other);
    const entries = Object.entries(files);
    const same = (a: FileState, b: FileState | undefined) => !!b && STATE_KEYS.every((k) => a[k] === b[k]);
    const { saved } = this;
    if (saved && rest === saved.rest && entries.length === saved.files.size && entries.every(([p, f]) => same(f, saved.files.get(p)))) return;
    const now = { rest, files: new Map(entries.map(([p, f]) => [p, { ...f }])) };
    await writeState(this.dir, this.state);
    this.saved = now;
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

  /**
   * Sends every local change now and fetches others' changes. `remoteMaxAge`: others' changes
   * fetched this recently (ms) are recent enough, and Drive isn't asked again.
   */
  flush(remoteMaxAge = 0): Promise<void> {
    return this.run(() => this.pass(true, remoteMaxAge));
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

  private async pass(force: boolean, remoteMaxAge = 0) {
    if (this.closed) return;
    try {
      const acct = await account();
      if (!acct) throw new NotConnected();
      if (acct.driveAccess === false) throw new NotConnected(NEEDS_WHOLE_DRIVE);
      this.me = { sub: acct.sub, name: acct.name || acct.email };
      const local = await scanLocal(this.dir);
      await this.localPass(local, force);
      if (force ? Date.now() - this.lastPoll >= remoteMaxAge : Date.now() - this.lastPoll >= POLL_MS) {
        await this.remotePass();
        this.lastPoll = Date.now();
      }
      await this.presencePass(force);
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
      await this.saveState();
    }
  }

  /** Whether each text file differs from its base, kept while neither the file nor the base changes */
  private pendingCache = new Map<string, { mtime: number; size: number; base: string | undefined; pending: boolean }>();

  /** Files not yet the same here and on Drive. Runs every pass, so files are only reread when they change. */
  private countPending(local: Map<string, LocalFile>): number {
    let n = this.newSince.size + this.missingSince.size;
    const seen = new Set<string>();
    for (const [p, f] of Object.entries(this.state.files)) {
      const l = local.get(p);
      if (!l || f.kind === 'bin') continue;
      seen.add(p);
      const c = this.pendingCache.get(p);
      let pending: boolean;
      if (c && c.mtime === l.mtime && c.size === l.size && c.base === f.base) pending = c.pending;
      else {
        const t = readText(l.full);
        pending = !!t && t.text !== f.base;
        this.pendingCache.set(p, { mtime: l.mtime, size: l.size, base: f.base, pending });
      }
      if (pending) n++;
    }
    for (const p of this.pendingCache.keys()) if (!seen.has(p)) this.pendingCache.delete(p);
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

    // Drop vanished untracked paths so rename detection never reads a missing entry.
    for (const p of [...this.newSince.keys()]) {
      if (!local.has(p)) this.newSince.delete(p);
    }

    // A missing file and a new file with the same content: a rename or move.
    for (const [from, since] of [...this.missingSince]) {
      if (!ready(since)) continue;
      const f = this.state.files[from];
      if (!f) {
        this.missingSince.delete(from);
        continue;
      }
      for (const [to, since2] of [...this.newSince]) {
        if (!ready(since2)) continue;
        const l = local.get(to);
        if (!l) {
          this.newSince.delete(to);
          continue;
        }
        let same = false;
        if (f.kind === 'bin') {
          const buf = await readFile(l.full).catch(() => null);
          same = !!buf && !!f.md5 && md5(buf) === f.md5;
        } else if (TEXT_EXT.test(to) && f.base !== undefined) {
          const t = readText(l.full);
          same = t !== null && t.text === f.base;
        }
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
      try {
        await this.sendChange(p, l, f);
      } catch (e) {
        // Not sent because of the connection: still to do on the next pass. (A file Google refuses
        // isn't tried again until it changes, or it would hold up the others.)
        if (passing(e)) this.changedAt.set(p, 0);
        throw e;
      }
    }
  }

  /** Sends a changed file to Drive. */
  private async sendChange(p: string, l: LocalFile, f: FileState) {
    if (f.kind === 'doc') return; // converted in the remote pass, with this text
    if (l.size > MAX_FILE_SIZE) {
      this.notice('warning', `${p} is larger than 100 MB and isn't synced with Google Drive.`, p, `big:${p}`);
      return;
    }
    if (f.kind === 'text') {
      const t = readText(l.full);
      if (t && t.text !== f.base) await this.syncText(p, f);
      return;
    }
    const data = await readFile(l.full).catch(() => null);
    if (!data) return;
    const sum = md5(data);
    if (sum === f.md5) return;
    // A co-author may have changed it on Drive too: uploading would replace theirs unseen.
    const meta = await drive.getFile(f.id);
    if (meta.md5Checksum && meta.md5Checksum !== f.md5 && meta.md5Checksum !== sum && !meta.trashed) {
      await this.pullBinary(p, f, meta);
      return;
    }
    const r = meta.md5Checksum === sum ? meta : await drive.updateFileContent(f.id, data, mimeOf(p));
    f.md5 = r.md5Checksum ?? sum;
    f.version = r.version;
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
    if (TEXT_EXT.test(p) && l.size <= MAX_TEXT_SIZE) {
      const t = readText(l.full);
      if (!t) return;
      const data = Buffer.from(t.text, 'utf8');
      const file = await drive.uploadFile(name, parent, data, TEXT_MIME);
      this.state.files[p] = { id: file.id, kind: 'text', parent, crlf: t.crlf, base: t.text, md5: file.md5Checksum ?? md5(data), version: file.version };
    } else {
      const data = await readFile(l.full);
      const file = await drive.uploadFile(name, parent, data, mimeOf(p));
      this.state.files[p] = { id: file.id, kind: 'bin', parent, md5: file.md5Checksum ?? md5(data), version: file.version };
    }
    this.seen.set(p, { mtime: l.mtime, size: l.size });
  }

  private async moveRemote(from: string, to: string) {
    const f = this.state.files[from];
    const parent = await this.ensureFolder(parentPath(to));
    await drive.moveFile(f.id, baseName(to), parent, f.parent);
    f.parent = parent;
    delete this.state.files[from];
    this.state.files[to] = f;
    this.seen.delete(from);
  }

  /**
   * Brings a text file and its Drive copy together: others' changes since the base are merged
   * with the local ones (three-way); the result is uploaded if Drive doesn't have it and written to
   * disk if the file doesn't. `remote`: the file as just listed, if it was.
   */
  private async syncText(p: string, f: FileState, remote?: DriveFile) {
    const local = readText(safeJoin(this.dir, p));
    if (!local) return; // deleted here: handled as a local deletion
    f.crlf = local.crlf;
    const base = f.base ?? '';
    const meta = remote ?? (await drive.getFile(f.id));
    let onDrive = base;
    let theirs = base;
    if (meta.md5Checksum === undefined || meta.md5Checksum !== f.md5) {
      onDrive = toLF(decodeText(await drive.download(f.id)));
      theirs = onDrive;
      // Someone uploaded over this side's last upload without having seen it (both sent within a
      // moment): theirs is built on the content before ours, so ours is merged back in.
      if (f.prevBase !== undefined && f.prevMd5 && builtOn(meta) === f.prevMd5 && f.md5 !== f.prevMd5) {
        const m = merge3(f.prevBase, base, onDrive);
        if (m.conflicts) await this.keepConflict(p, onDrive, m.conflicts);
        theirs = m.text;
      }
    }
    const m = merge3(base, local.text, theirs);
    if (m.conflicts) await this.keepConflict(p, theirs, m.conflicts);
    if (m.text !== onDrive) {
      const data = Buffer.from(m.text, 'utf8');
      const r = await drive.updateFileContent(f.id, data, TEXT_MIME, {
        properties: { [EDIT_PROP]: `${meta.md5Checksum ?? ''}>${md5(data)}` },
        // An earlier SynTeX's property would be about its own upload, not this one.
        appProperties: { [OLD_BASE_PROP]: null },
      });
      Object.assign(f, { base: m.text, md5: r.md5Checksum ?? md5(data), version: r.version, prevBase: onDrive, prevMd5: meta.md5Checksum });
    } else {
      Object.assign(f, { base: onDrive, md5: meta.md5Checksum, version: meta.version, prevBase: undefined, prevMd5: undefined });
    }
    if (m.text !== local.text) await this.writeLocal(p, f, local.text, m.text);
  }

  /**
   * Writes text that came from Drive to disk. Reading, comparing and writing happen synchronously,
   * so a save from the editor (in this same process) can't slip in between. If the file changed
   * since `expected` was read (the user is typing), the new typing is merged in, and sent on the
   * next pass.
   */
  private async writeLocal(p: string, f: FileState, expected: string, text: string) {
    const full = safeJoin(this.dir, p);
    await keepOriginal(this.dir, p, full).catch(() => {});
    if (!existsSync(full)) return; // deleted meanwhile: handled as a local deletion
    const now = toLF(decodeText(readFileSync(full)));
    const merged = now === expected ? null : merge3(expected, now, text);
    if (merged?.conflicts) await this.keepConflict(p, text, merged.conflicts);
    const out = merged ? merged.text : text;
    if (out !== now) writeTextFile(this.dir, p, out, !!f.crlf);
    // Don't send this write back as a local change (unless it holds new typing).
    const s = statSync(full);
    this.seen.set(p, { mtime: s.mtimeMs, size: s.size });
    if (out === text) this.changedAt.delete(p);
    else this.changedAt.set(p, 0);
    await recordVersion(this.dir, p, out).catch(() => {});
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
    // List all known folders; new subfolders are listed in the same pass.
    const listing = new Map<string, DriveFile>();
    const listed = new Set<string>();
    let toList = [...new Set(Object.values(s.folders))];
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
    const fileCount = [...listing.values()].filter((f) => f.mimeType !== FOLDER_MIME).length;
    if (fileCount > MAX_FILES) {
      throw new HttpError(400, `This Drive folder holds more than ${MAX_FILES} files with its subfolders; it's too large to sync as a project.`);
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

    // Files and their paths; the manifest is handled separately, Docs are converted below.
    const remote = new Map<string, { path: string; file: DriveFile }>();
    const byPath = new Map<string, string>();
    const docs: { path: string; file: DriveFile }[] = [];
    for (const f of listing.values()) {
      if (f.mimeType === FOLDER_MIME) continue;
      if (f.parents?.includes(s.folderId) && f.name === MANIFEST_NAME) {
        if (!s.manifestId) s.manifestId = f.id;
        if (f.id === s.manifestId && f.version !== this.manifestVersion) await this.readManifest(f);
        continue;
      }
      if (!usableName(f.name)) continue;
      const parent = f.parents?.map((pid) => folderPath.get(pid)).find((x) => x !== undefined);
      if (parent === undefined) continue;
      const path = parent ? `${parent}/${f.name}` : f.name;
      if (f.mimeType === DOC_MIME) {
        if (TEXT_EXT.test(f.name)) docs.push({ path, file: f });
        continue;
      }
      if (f.mimeType.startsWith('application/vnd.google-apps.')) continue; // Sheets, shortcuts…
      if (byPath.has(path)) {
        this.notice('warning', `Google Drive has two files named ${path}; only the first is synced. Rename or remove the other in Drive.`, path, `dup:${path}`);
        continue;
      }
      byPath.set(path, f.id);
      remote.set(f.id, { path, file: f });
    }

    await this.readPresence();
    await this.convertDocs(docs, remote, byPath);

    // A Doc this side tracked that a co-author's SynTeX already converted: follow the plain file.
    for (const [p, f] of Object.entries(s.files)) {
      const id = byPath.get(p);
      if (f.kind !== 'doc' || !id || id === f.id) continue;
      const file = remote.get(id)!.file;
      s.files[p] = { id, kind: 'text', parent: file.parents?.[0] ?? f.parent, base: f.base ?? '', crlf: f.crlf };
    }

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
      // Allow case-only renames on case-insensitive filesystems (Windows/macOS).
      if (s.files[path] || (existsSync(dst) && !samePath(src, dst))) {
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

    // Never adopt a remote file whose Drive id is already tracked (e.g. a skipped rename above).
    const trackedIds = new Set(Object.values(s.files).map((f) => f.id));
    const toAdopt: { path: string; file: DriveFile }[] = [];
    const toUpdate: { path: string; f: FileState; file: DriveFile }[] = [];
    for (const [id, { path, file }] of remote) {
      const f = s.files[path];
      if (f && f.id !== id) continue; // another file is synced at this path
      if (!f) {
        if (trackedIds.has(id)) continue;
        toAdopt.push({ path, file });
      } else if (file.md5Checksum && file.md5Checksum !== f.md5) {
        if (Number(file.size ?? 0) > MAX_FILE_SIZE) {
          this.notice('warning', `${path} on Google Drive is larger than 100 MB and isn't downloaded.`, path, `bigr:${path}`);
          continue;
        }
        toUpdate.push({ path, f, file });
      }
    }

    // Download new files with bounded concurrency (speeds up initial join).
    let adoptIdx = 0;
    const adoptWorker = async () => {
      while (adoptIdx < toAdopt.length) {
        const item = toAdopt[adoptIdx++];
        await this.adoptRemote(item.path, item.file);
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, toAdopt.length) }, adoptWorker));

    for (const { path, f, file } of toUpdate) {
      if (f.kind === 'text') await this.syncText(path, f, file);
      else await this.pullBinary(path, f, file);
    }

    await this.adoptMain();
  }

  /**
   * Turns the project's Google Docs (made by earlier versions of SynTeX) into plain files of the
   * same name; the Docs go to Drive's trash. Unsent local changes are merged into the text.
   */
  private async convertDocs(
    docs: { path: string; file: DriveFile }[],
    remote: Map<string, { path: string; file: DriveFile }>,
    byPath: Map<string, string>,
  ) {
    let converted = 0;
    for (const { path, file } of docs) {
      if (byPath.has(path)) {
        // Converted already (by a co-author whose SynTeX couldn't move it to the trash): the owner's can.
        if (!this.leftoverTried.has(file.id)) {
          this.leftoverTried.add(file.id);
          await drive.trashFile(file.id).catch(() => {});
        }
        continue;
      }
      const text = await drive.exportText(file.id);
      const full = safeJoin(this.dir, path);
      const local = readText(full);
      const had = this.state.files[path]?.id === file.id ? this.state.files[path] : undefined;
      if (had && !local) continue; // deleted here: the local pass sends the Doc to the trash
      let out = text;
      if (local && had?.base !== undefined) {
        const m = merge3(had.base, local.text, text);
        if (m.conflicts) await this.keepConflict(path, text, m.conflicts);
        out = m.text;
      } else if (local && local.text !== text) {
        // On both sides but not synced yet: Drive's text wins, the local one is kept in History.
        await this.keepConflict(path, local.text, 1);
      }
      const parent = file.parents?.[0] ?? this.state.folderId;
      const data = Buffer.from(out, 'utf8');
      const plain = await drive.uploadFile(file.name, parent, data, TEXT_MIME);
      // Only the owner can trash a file in someone's Drive; a co-author's SynTeX leaves it to them.
      await drive.trashFile(file.id).catch(() => {});
      const f: FileState = { id: plain.id, kind: 'text', parent, crlf: !!local?.crlf, base: out, md5: plain.md5Checksum ?? md5(data), version: plain.version };
      this.state.files[path] = f;
      await mkdir(dirname(full), { recursive: true });
      if (local) {
        if (out !== local.text) await this.writeLocal(path, f, local.text, out);
      } else writeFileSync(full, out, 'utf8');
      const s = statSync(full);
      this.seen.set(path, { mtime: s.mtimeMs, size: s.size });
      this.newSince.delete(path);
      byPath.set(path, plain.id);
      remote.set(plain.id, { path, file: plain });
      converted++;
    }
    if (converted) {
      this.notice(
        'info',
        `${converted === 1 ? 'One Google Doc' : `${converted} Google Docs`} of this project became plain text files in Drive, as SynTeX now keeps them; the Docs are in Drive's trash. Co-authors need this version of SynTeX too.`,
      );
    }
  }

  /** Sets the main file from the shared project's manifest, if none is set here yet. */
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
    const parent = file.parents?.[0] ?? this.state.folderId;
    if (Number(file.size ?? 0) > MAX_FILE_SIZE) {
      this.notice('warning', `${path} on Google Drive is larger than 100 MB and isn't downloaded.`, path, `bigr:${path}`);
      return;
    }
    await mkdir(dirname(full), { recursive: true });
    const data = await drive.download(file.id);
    const sum = file.md5Checksum ?? md5(data);
    if (TEXT_EXT.test(path) && data.length <= MAX_TEXT_SIZE) {
      const text = toLF(decodeText(data));
      const local = existsSync(full) ? readText(full) : null;
      if (local && local.text !== text) {
        // Created on both sides: Drive's file wins, the local text is kept in History.
        await keepOriginal(this.dir, path, full).catch(() => {});
        await this.keepConflict(path, local.text, 1);
      }
      writeTextFile(this.dir, path, text, !!local?.crlf);
      this.state.files[path] = { id: file.id, kind: 'text', parent, crlf: !!local?.crlf, base: text, md5: sum, version: file.version };
    } else {
      if (existsSync(full) && md5(await readFile(full)) !== md5(data)) await this.toTrash(path);
      await writeFile(full, data);
      this.state.files[path] = { id: file.id, kind: 'bin', parent, md5: sum, version: file.version };
    }
    const s = statSync(full);
    this.seen.set(path, { mtime: s.mtimeMs, size: s.size });
    this.newSince.delete(path);
  }

  private async pullBinary(p: string, f: FileState, file: DriveFile) {
    const full = safeJoin(this.dir, p);
    // First, so a download that fails leaves the local file where it is.
    const data = await drive.download(file.id);
    const local = existsSync(full) ? md5(await readFile(full)) : null;
    if (local && local !== f.md5 && local !== md5(data)) {
      // Changed on both sides: Drive's version wins, the local one goes to .syntex/trash.
      await this.toTrash(p);
      this.notice('warning', `${p} changed both here and on Google Drive. Drive's version was kept; yours is in the project's .syntex/trash folder.`, p);
    }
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
    if (f && f.kind !== 'bin') {
      const t = readText(full);
      if (t && t.text !== f.base) await recordVersion(this.dir, p, t.text, 'conflict').catch(() => {});
    }
    await this.toTrash(p);
    delete this.state.files[p];
    this.seen.delete(p);
    this.missingSince.delete(p);
    this.notice('info', `${p} ${why}; the local copy was moved to the project's .syntex/trash folder.`, p);
  }

  // --- Manifest ------------------------------------------------------------------

  /** The shared project's main file, from the manifest SynTeX keeps in its Drive folder. */
  private async readManifest(f: DriveFile) {
    try {
      const m = JSON.parse((await drive.download(f.id)).toString('utf8')) as Manifest;
      this.manifestMain = typeof m.main === 'string' ? m.main : null;
      this.manifestVersion = f.version;
    } catch (e) {
      if (e instanceof OfflineError) throw e;
      /* an unreadable manifest only costs the main file */
    }
  }

  // --- Presence -----------------------------------------------------------------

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

/** .syntex-project.json in the project's Drive folder: marks it as a SynTeX project. */
interface Manifest {
  format: number;
  app?: string;
  main?: string | null;
}

// --- Engines per project -----------------------------------------------------------

const engines = new Map<string, SyncEngine>();
/** Ref-counted busy folders (renamed, removed, unlinked, shared or downloaded): no engine starts meanwhile. */
const busy = new Map<string, number>();
const dirLocks = new Map<string, Promise<unknown>>();
export const isBusy = (dir: string) => (busy.get(dir) ?? 0) > 0;
const markBusy = (dir: string) => busy.set(dir, (busy.get(dir) ?? 0) + 1);
const unmarkBusy = (dir: string) => {
  const next = (busy.get(dir) ?? 1) - 1;
  if (next <= 0) busy.delete(dir);
  else busy.set(dir, next);
};

/** The running engine for a project folder linked to Drive (started if needed); null if not linked. */
export function engineFor(dir: string): SyncEngine | null {
  if (isBusy(dir)) return null;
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
  if (isBusy(dir)) return;
  let e = engines.get(dir);
  if (e?.running) return;
  if (!e) {
    const state = readState(dir);
    if (!state) return;
    e = new SyncEngine(dir, state);
    e.presenceOn = false;
    engines.set(dir, e);
  }
  try {
    await e.flush();
  } finally {
    // Not opened meanwhile: nothing keeps it, so it doesn't stay in memory (or get flushed at quit).
    if (!e.running && engines.get(dir) === e) engines.delete(dir);
  }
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

/** Stops a folder's sync, waits for the step under way (serialized per folder), and does `work` before it can start again. */
export async function withoutEngine<T>(dir: string, work: () => Promise<T>): Promise<T> {
  const prev = dirLocks.get(dir) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const tail = prev.catch(() => {}).then(() => gate);
  dirLocks.set(dir, tail);
  await prev.catch(() => {});
  markBusy(dir);
  try {
    const e = engines.get(dir);
    await e?.close();
    engines.delete(dir);
    return await work();
  } finally {
    unmarkBusy(dir);
    release();
    if (dirLocks.get(dir) === tail) dirLocks.delete(dir);
  }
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
      // Others' changes fetched in the last few seconds (the engine checks every POLL_MS) are as
      // recent as what the editor shows; asking Drive again only delays the compile.
      e.flush(POLL_MS),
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
  // The regular backup and the user may both ask: one Drive folder is enough.
  if (isBusy(dir)) throw new HttpError(409, 'This project is being sent to Google Drive already.');
  markBusy(dir);
  try {
    return await upload(name, dir, main);
  } finally {
    unmarkBusy(dir);
  }
}

async function upload(name: string, dir: string, main: string | null): Promise<{ folderUrl: string }> {
  const acct = await account();
  if (!acct) throw new NotConnected();
  if (acct.driveAccess === false) throw new NotConnected(NEEDS_WHOLE_DRIVE);
  const root = await drive.createFolder(`SynTeX – ${name}`);
  try {
    const state: SyncState = { format: 1, folderId: root.id, folders: { '': root.id }, files: {} };
    const engine = new SyncEngine(dir, state);
    const local = await scanLocal(dir);
    const items = [...local.entries()].filter(([, l]) => l.size <= MAX_FILE_SIZE);
    // Create all unique subfolders sequentially first so parallel file uploads never race on ensureFolder.
    const dirs = [...new Set(items.map(([p]) => parentPath(p)).filter(Boolean))].sort((a, b) => a.split('/').length - b.split('/').length);
    for (const d of dirs) {
      let cur = '';
      for (const seg of d.split('/')) {
        const next = cur ? `${cur}/${seg}` : seg;
        if (!(next in state.folders)) {
          const f = await drive.createFolder(seg, state.folders[cur]);
          state.folders[next] = f.id;
        }
        cur = next;
      }
    }
    let idx = 0;
    const worker = async () => {
      while (idx < items.length) {
        const [p, l] = items[idx++];
        await engine.createRemote(p, l);
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, items.length) }, worker));
    const manifest: Manifest = { format: 2, app: 'SynTeX', main };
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
  if (acct.driveAccess === false) throw new NotConnected(NEEDS_WHOLE_DRIVE);
  const id = parseFolderId(folderId);
  let root: DriveFile;
  try {
    root = await drive.getFile(id);
  } catch (e) {
    if (e instanceof GoogleApiError && (e.status === 404 || e.status === 403)) {
      throw new HttpError(404, 'Google Drive doesn\'t show this folder to your account. Check the link, and that it was shared with this Google account.');
    }
    throw e;
  }
  if (root.mimeType !== FOLDER_MIME) throw new HttpError(400, 'This is a file, not a folder; choose the project\'s folder.');

  let dir: string;
  if (target) {
    dir = resolve(target);
    if (existsSync(dir)) {
      const st = await stat(dir).catch(() => null);
      if (!st?.isDirectory()) throw new HttpError(400, 'The chosen path is a file, not a folder.');
      if (existsSync(join(dir, '.syntex')) || (await readdir(dir)).some((n) => !n.startsWith('.'))) {
        throw new HttpError(409, 'The chosen folder isn\'t empty; choose an empty folder or let SynTeX make one.');
      }
    }
  } else {
    const rawBase = root.name
      .replace(/^SynTeX\s*[–-]\s*/, '')
      .replace(/[^\p{L}\p{N} ._-]/gu, '-')
      .replace(/\.{2,}/g, '.')
      .replace(/^[^\p{L}\p{N}]+/u, '')
      .slice(0, 70)
      .replace(/[-. ]+$/u, '');
    const base = rawBase && isPortableProjectName(rawBase) ? rawBase : 'shared';
    let name = base;
    const links = readLinks();
    for (let i = 2; existsSync(join(PROJECTS_DIR, name)) || Object.hasOwn(links, name); i++) name = `${base}-${i}`;
    if (!isValidProjectName(name)) throw new HttpError(400, `Couldn't make a project name from "${root.name}"`);
    dir = join(PROJECTS_DIR, name);
  }
  if (isBusy(dir)) throw new HttpError(409, 'This folder is already being synced or modified.');
  const made = !existsSync(dir);
  // The regular backup would take the half-downloaded folder for a project that isn't in Drive yet.
  markBusy(dir);
  try {
    await mkdir(dir, { recursive: true });
    const state: SyncState = { format: 1, folderId: id, folders: { '': id }, files: {} };
    const engine = new SyncEngine(dir, state);
    // The first remote pass downloads everything, and sets the main file from the manifest.
    try {
      await engine.remotePass();
    } catch (e) {
      // Nothing usable was made: don't leave a half-downloaded project behind.
      if (made) await rm(dir, { recursive: true, force: true });
      throw e;
    }
    await writeState(dir, state);
  } finally {
    unmarkBusy(dir);
  }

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
  await withoutEngine(dir, () => rm(stateFile(dir), { force: true }));
}
