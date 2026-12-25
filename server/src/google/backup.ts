// Keeping every project in Google Drive, so the same projects can be opened on other computers.
//
// With "Keep all projects in Google Drive" on, every project on this computer that isn't linked yet
// is shared to its own private `SynTeX – <name>` Drive folder (nobody else sees it unless the user
// shares it in Drive), at start-up, after a project is made, and every few minutes. Linked projects
// that aren't open get a sync pass at the same times, so changes that weren't sent before quitting
// go out on the next start. On another computer, projects in Drive that aren't there yet are listed
// for download.
//
// A project whose name is already in Drive but isn't linked here (the same paper copied to this
// computer some other way) isn't uploaded a second time: the user decides.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeJson } from '../jsonFile.ts';
import { listProjects, type ProjectInfo } from '../links.ts';
import { CONFIG_DIR, HttpError, samePath } from '../paths.ts';
import { NotConnected, OfflineError, account } from './auth.ts';
import * as drive from './drive.ts';
import { MANIFEST_NAME, isBusy, readState, shareProject, syncInBackground } from './sync.ts';

const prefsFile = () => process.env.SYNTEX_GDRIVE_BACKUP_FILE ?? join(CONFIG_DIR, 'gdrive-backup.json');

/** How often projects are checked while SynTeX runs. */
const EVERY_MS = 5 * 60_000;
/** A change in the project list is acted on after this pause. */
const DEBOUNCE_MS = 2000;

interface Prefs {
  auto: boolean;
  /** Folders the user stopped syncing: not uploaded again automatically */
  skip: string[];
}

export interface BackupProblem {
  name: string;
  error: string;
  /** A project with this name is in Drive already, not linked to this folder */
  inDrive?: boolean;
}

export interface BackupStatus {
  auto: boolean;
  running: boolean;
  /** The project being uploaded */
  current: string | null;
  /** Projects on this computer not in Drive (skipped ones not counted) */
  notInDrive: number;
  problems: BackupProblem[];
  lastRun: number | null;
}

export interface DriveProject {
  folderId: string;
  name: string;
  modifiedTime?: string;
  /** Who shared it, for a project in someone else's Drive */
  sharedBy?: string;
}

function readPrefs(): Prefs {
  try {
    const p = JSON.parse(readFileSync(prefsFile(), 'utf8')) as Partial<Prefs>;
    return { auto: p.auto === true, skip: Array.isArray(p.skip) ? p.skip.filter((s) => typeof s === 'string') : [] };
  } catch {
    return { auto: false, skip: [] };
  }
}

let prefsQueue: Promise<unknown> = Promise.resolve();
function updatePrefs(fn: (p: Prefs) => void): Promise<void> {
  const run = prefsQueue.then(async () => {
    const prefs = readPrefs();
    fn(prefs);
    await writeJson(prefsFile(), prefs);
  });
  prefsQueue = run.catch(() => {});
  return run;
}

let main: (dir: string) => Promise<string | null> = async () => null;
let running: Promise<void> | null = null;
let rerunNeeded = false;
let pendingRetry = false;
let current: string | null = null;
let lastRun: number | null = null;
/** By folder path; failed ones are retried only when the user asks (or after a restart). */
let problems = new Map<string, BackupProblem>();
let debounce: NodeJS.Timeout | undefined;
let timer: NodeJS.Timeout | undefined;

const isSkipped = (prefs: Prefs, path: string) => prefs.skip.some((s) => samePath(s, path));
const driveName = (folderName: string) => folderName.replace(/^SynTeX\s*[–-]\s*/, '');

/** Starts the regular checks; `readMain` gives a project's main file (kept in the Drive manifest). */
export function startBackup(readMain: (dir: string) => Promise<string | null>) {
  main = readMain;
  scheduleBackup();
  clearInterval(timer);
  timer = setInterval(() => void runBackup(false), EVERY_MS);
  timer.unref();
}

export function stopBackup() {
  clearInterval(timer);
  clearTimeout(debounce);
}

/** After the project list changed (new, duplicated or added project). */
export function scheduleBackup() {
  clearTimeout(debounce);
  debounce = setTimeout(() => void runBackup(false), DEBOUNCE_MS);
  debounce.unref();
}

export async function backupStatus(): Promise<BackupStatus> {
  const prefs = readPrefs();
  let notInDrive = 0;
  for (const p of await listProjects()) {
    if (!p.missing && !readState(p.path) && !isSkipped(prefs, p.path)) notInDrive++;
  }
  return { auto: prefs.auto, running: !!running, current, notInDrive, problems: [...problems.values()], lastRun };
}

/** Turns automatic backup on (uploading what isn't in Drive yet) or off (links stay). */
export async function setAutoBackup(on: boolean) {
  await updatePrefs((prefs) => {
    prefs.auto = on;
    if (on) problems = new Map();
  });
  if (on) void runBackup(true);
}

/** The user stopped syncing this folder: don't upload it again by itself. */
export async function skipFolder(path: string) {
  await updatePrefs((prefs) => {
    if (!isSkipped(prefs, path)) prefs.skip.push(path);
    problems.delete(path);
  });
}

/** The user shared this folder (again) themselves. */
export async function unskipFolder(path: string) {
  await updatePrefs((prefs) => {
    prefs.skip = prefs.skip.filter((s) => !samePath(s, path));
    problems.delete(path);
  });
}

/** Drive folder id → the name of the project here that's linked to it */
async function localByFolder(): Promise<Map<string, string>> {
  const local = new Map<string, string>();
  for (const p of await listProjects()) {
    const s = readState(p.path);
    if (s) local.set(s.folderId, p.name);
  }
  return local;
}

const ownerName = (f: drive.DriveFile) =>
  f.ownedByMe === false ? f.owners?.[0]?.displayName || f.owners?.[0]?.emailAddress || 'someone' : undefined;

export interface DriveFolder {
  id: string;
  name: string;
  /** Who shared it, for someone else's folder */
  sharedBy?: string;
  /** A SynTeX project folder (it has SynTeX's manifest) */
  project: boolean;
  /** The project here that's linked to it */
  local: string | null;
}

/** Drive folders to open as a project: "root" (My Drive), "shared" (shared with me) or inside a folder id. */
export async function browseFolders(where: string): Promise<DriveFolder[]> {
  if (where !== 'root' && where !== 'shared' && !/^[\w-]{10,200}$/.test(where)) throw new HttpError(400, 'Not a Google Drive folder');
  const folders = await drive.listFolders(where);
  const projects = await drive.foldersHolding(folders.map((f) => f.id), MANIFEST_NAME);
  const local = await localByFolder();
  return folders.map((f) => {
    const owner = ownerName(f);
    return { id: f.id, name: f.name, ...(owner ? { sharedBy: owner } : {}), project: projects.has(f.id), local: local.get(f.id) ?? null };
  });
}

/** SynTeX projects in this account's Drive or shared with it, with the local name of those already here. */
export async function driveProjects(): Promise<(DriveProject & { local: string | null })[]> {
  const local = await localByFolder();
  const manifests = await drive.findByName(MANIFEST_NAME);
  const folderIds = [...new Set(manifests.map((m) => m.parents?.[0]).filter((id): id is string => !!id))];
  const out: (DriveProject & { local: string | null })[] = [];
  const CONCURRENCY = 6;
  let nextIdx = 0;
  const worker = async () => {
    while (nextIdx < folderIds.length) {
      const id = folderIds[nextIdx++];
      try {
        const f = await drive.getFile(id, 'id,name,mimeType,trashed,modifiedTime,ownedByMe,owners(displayName,emailAddress)');
        if (f.trashed || f.mimeType !== 'application/vnd.google-apps.folder') continue;
        const owner = ownerName(f);
        out.push({ folderId: id, name: driveName(f.name), modifiedTime: f.modifiedTime, ...(owner ? { sharedBy: owner } : {}), local: local.get(id) ?? null });
      } catch (e) {
        if (e instanceof drive.GoogleApiError && (e.status === 403 || e.status === 404)) continue;
        throw e;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, folderIds.length) }, worker));
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Uploads projects that aren't in Drive (when automatic backup is on) and syncs linked ones that
 * aren't open. `retry`: also the
 * ones that failed before. Runs one at a time; a second call schedules a follow-up pass.
 */
export function runBackup(retry: boolean): Promise<void> {
  if (running) {
    rerunNeeded = true;
    if (retry) pendingRetry = true;
    return running;
  }
  let nextRetry = retry;
  running = (async () => {
    try {
      do {
        rerunNeeded = false;
        const doRetry = nextRetry;
        nextRetry = false;
        const acct = await account().catch(() => null);
        if (!acct || acct.driveAccess === false) return;
        const prefs = readPrefs();
        if (doRetry) problems = new Map();
        const projects = (await listProjects()).filter((p) => !p.missing);
        if (prefs.auto) await shareMissing(prefs, projects);
        // Linked projects nobody has open: send what wasn't sent, fetch what changed elsewhere.
        for (const p of projects) {
          if (readState(p.path)) await syncInBackground(p.path).catch(() => {});
        }
        lastRun = Date.now();
        if (rerunNeeded) {
          nextRetry = pendingRetry;
          pendingRetry = false;
        }
      } while (rerunNeeded);
    } catch {
      /* offline or signed out: the next run tries again */
    } finally {
      current = null;
      rerunNeeded = false;
      pendingRetry = false;
      running = null;
    }
  })();
  return running;
}

async function shareMissing(prefs: Prefs, projects: ProjectInfo[]) {
  const toShare = projects.filter((p) => !readState(p.path) && !isSkipped(prefs, p.path) && !problems.has(p.path));
  if (!toShare.length) return;
  // The same paper copied here some other way: uploading would make a second Drive folder.
  // (Projects others shared with this account don't count: this backup is a separate copy.)
  const inDrive = new Set((await driveProjects()).filter((d) => !d.local && !d.sharedBy).map((d) => d.name.toLocaleLowerCase()));
  for (const p of toShare) {
    const latestPrefs = readPrefs();
    if (!latestPrefs.auto) break;
    // Being downloaded from Drive, renamed or removed right now; or linked or stopped since the list was made
    if (isBusy(p.path) || readState(p.path) || isSkipped(latestPrefs, p.path) || !existsSync(p.path)) continue;
    if (inDrive.has(p.name.toLocaleLowerCase())) {
      problems.set(p.path, {
        name: p.name,
        inDrive: true,
        error: 'A project with this name is in your Drive already, but it isn\'t linked to this folder.',
      });
      continue;
    }
    current = p.name;
    try {
      await shareProject(p.name, p.path, await main(p.path));
    } catch (e) {
      if (e instanceof OfflineError || e instanceof NotConnected) throw e;
      problems.set(p.path, { name: p.name, error: (e as Error).message });
    }
  }
}
