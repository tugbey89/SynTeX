// The Projects screen: every project with when it was last opened and changed, and renaming,
// duplicating and removing projects.
import { existsSync, readFileSync } from 'node:fs';
import { cp, mkdir, readdir, rename, stat } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { whenCompiled } from './compiler.ts';
import { flushBeforeCompile, withoutEngine } from './google/sync.ts';
import { writeJson } from './jsonFile.ts';
import { listProjects, updateLinks, type ProjectInfo } from './links.ts';
import { HttpError, LINKS_FILE, PROJECTS_DIR, isPortableProjectName, isValidProjectName, projectDir, readLinks, safeJoin, samePath } from './paths.ts';

/** When each project was last opened (name → ms), kept next to the list of outside folders. */
export const RECENT_FILE = process.env.SYNTEX_RECENT ?? join(dirname(LINKS_FILE), 'recent-projects.json');
/** Projects taken off the top bar's project menu (they stay on the Projects screen). */
export const MENU_FILE = process.env.SYNTEX_PROJECT_MENU ?? join(dirname(LINKS_FILE), 'project-menu.json');

export interface ProjectSummary extends ProjectInfo {
  /** Last opened in SynTeX (ms) */
  opened?: number;
  /** Last change to a file or folder at the top of the project (ms) */
  modified?: number;
  /** Synced with Google Drive */
  drive?: boolean;
  /** Shown in the top bar's project menu (until taken off it; opening the project puts it back) */
  inMenu: boolean;
}

function readRecent(): Record<string, number> {
  try {
    const data = JSON.parse(readFileSync(RECENT_FILE, 'utf8')) as Record<string, unknown>;
    return Object.fromEntries(Object.entries(data).filter((e): e is [string, number] => typeof e[1] === 'number'));
  } catch {
    return {};
  }
}

let recentQueue: Promise<unknown> = Promise.resolve();
function updateRecent(fn: (recent: Record<string, number>) => boolean | void): Promise<void> {
  const run = recentQueue.then(async () => {
    const recent = readRecent();
    if (fn(recent) === false) return;
    await writeJson(RECENT_FILE, recent);
  });
  recentQueue = run.catch(() => {});
  return run;
}

let menuQueue: Promise<unknown> = Promise.resolve();
function updateHidden(fn: (hidden: string[]) => string[] | null): Promise<void> {
  const run = menuQueue.then(async () => {
    const next = fn(readHidden());
    if (next === null) return;
    await writeJson(MENU_FILE, { hidden: [...new Set(next)].sort() });
  });
  menuQueue = run.catch(() => {});
  return run;
}

function readHidden(): string[] {
  try {
    const h = (JSON.parse(readFileSync(MENU_FILE, 'utf8')) as { hidden?: unknown }).hidden;
    return Array.isArray(h) ? h.filter((n): n is string => typeof n === 'string') : [];
  } catch {
    return [];
  }
}

/** Takes projects off the top bar's project menu; nothing is deleted or moved. */
export async function hideFromMenu(names: string[]) {
  const known = new Set((await listProjects()).map((p) => p.name));
  await updateHidden((hidden) => [...hidden.filter((n) => known.has(n)), ...names.filter((n) => known.has(n))]);
}

/** Renames (to) or forgets (to = null) a project in the menu list. */
async function moveHidden(from: string, to: string | null) {
  await updateHidden((hidden) => {
    if (!hidden.includes(from)) return null;
    return [...hidden.filter((n) => n !== from), ...(to ? [to] : [])];
  });
}


/** The newest change among the project's top-level files and folders; cheap enough for a list. */
async function lastModified(dir: string): Promise<number | undefined> {
  try {
    let newest = 0;
    for (const e of await readdir(dir, { withFileTypes: true })) {
      if (e.name.startsWith('.')) continue;
      const s = await stat(join(dir, e.name)).catch(() => null);
      if (s && s.mtimeMs > newest) newest = s.mtimeMs;
    }
    return newest ? Math.round(newest) : undefined;
  } catch {
    return undefined;
  }
}

export async function listProjectSummaries(): Promise<ProjectSummary[]> {
  const recent = readRecent();
  const hidden = new Set(readHidden());
  return Promise.all(
    (await listProjects()).map(async (p) => ({
      ...p,
      opened: recent[p.name],
      inMenu: !hidden.has(p.name),
      ...(p.missing
        ? {}
        : { modified: await lastModified(p.path), drive: existsSync(join(p.path, '.syntex', 'gdrive.json')) }),
    })),
  );
}

export async function markOpened(name: string) {
  projectDir(name); // must exist
  await updateRecent((recent) => {
    recent[name] = Date.now();
  });
  await moveHidden(name, null);
}

/** Checks a name for a new project, or the new name of the project `from`. */
export function checkNewName(name: string, from?: string) {
  if (!isPortableProjectName(name)) {
    throw new HttpError(
      400,
      'Project names must start with a letter or digit, may only contain letters, digits, spaces, . _ - and can\'t end with a dot or a space',
    );
  }
  const folder = resolve(PROJECTS_DIR, name);
  // On Windows and macOS "thesis" → "Thesis" is the same folder, so it exists already; allow that rename.
  const itself = from !== undefined && samePath(resolve(PROJECTS_DIR, from), folder);
  const links = readLinks();
  if ((existsSync(folder) && !itself) || Object.hasOwn(links, name)) {
    throw new HttpError(409, `A project named "${name}" already exists`);
  }
}

/** Lets Drive sync send what's pending and finishes active compiles, then does `work` with sync stopped. */
async function whileQuiet<T>(dir: string, work: () => Promise<T>): Promise<T> {
  await flushBeforeCompile(dir, 10_000).catch(() => {});
  return withoutEngine(dir, async () => {
    await whenCompiled(dir);
    return work();
  });
}

/**
 * Renames a project. A project in the projects folder is renamed on disk; an outside folder
 * only gets a new name in the list (the folder keeps its name and place).
 */
export async function renameProject(from: string, to: string): Promise<void> {
  if (!isValidProjectName(from)) throw new HttpError(400, 'Invalid project name');
  to = to.trim();
  if (to === from) return;
  const links = readLinks();
  const managed = safeJoin(PROJECTS_DIR, from);
  checkNewName(to, from);
  if (existsSync(managed)) {
    await whileQuiet(managed, () => rename(managed, safeJoin(PROJECTS_DIR, to)));
  } else if (Object.hasOwn(links, from)) {
    await updateLinks((cur) => {
      if (!Object.hasOwn(cur, from)) throw new HttpError(404, `Project not found: ${from}`);
      cur[to] = cur[from];
      delete cur[from];
    });
  } else {
    throw new HttpError(404, `Project not found: ${from}`);
  }
  await updateRecent((recent) => {
    if (!Object.hasOwn(recent, from)) return false;
    recent[to] = recent[from];
    delete recent[from];
  });
  await moveHidden(from, to);
}

/** Build output, trash, history and the Drive link aren't copied: the copy starts fresh and unshared. */
const SKIP_IN_COPY = ['.syntex/build', '.syntex/trash', '.syntex/history', '.syntex/gdrive.json', '.git', 'node_modules'];

/** Copies a project into the projects folder under a new name. */
export async function duplicateProject(from: string, to: string): Promise<void> {
  to = to.trim();
  const src = projectDir(from);
  checkNewName(to);
  const skip = SKIP_IN_COPY.map((p) => join(src, ...p.split('/')));
  await cp(src, resolve(PROJECTS_DIR, to), {
    recursive: true,
    errorOnExist: true,
    filter: (path) => !skip.some((s) => path === s || path.startsWith(s + sep)),
  });
}

/**
 * Removes a project from the projects folder by moving it to the projects folder's .trash
 * (not shown in SynTeX; restore by moving it back). Outside folders are only taken off the list.
 */
export async function trashProject(name: string): Promise<{ trashedTo?: string }> {
  if (!isValidProjectName(name)) throw new HttpError(400, 'Invalid project name');
  const managed = safeJoin(PROJECTS_DIR, name);
  const links = readLinks();
  let result: { trashedTo?: string } = {};
  // A project in the projects folder wins over an outside folder of the same name, as in the list.
  if (existsSync(managed)) {
    const trash = join(PROJECTS_DIR, '.trash');
    await mkdir(trash, { recursive: true });
    // Local time, as the file manager shows it: "paper 2026-12-13 19-17"
    const d = new Date();
    const two = (n: number) => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}-${two(d.getMinutes())}-${two(d.getSeconds())}`;
    const target = join(trash, `${name} ${stamp}`);
    await whileQuiet(managed, () => rename(managed, target));
    result = { trashedTo: relative(PROJECTS_DIR, target).split(sep).join('/') };
  } else if (Object.hasOwn(links, name)) {
    const linkedDir = links[name];
    const remove = () =>
      updateLinks((cur) => {
        delete cur[name];
      });
    if (existsSync(linkedDir)) await whileQuiet(linkedDir, remove);
    else await remove();
  } else {
    throw new HttpError(404, `Project not found: ${name}`);
  }
  await updateRecent((recent) => {
    if (!Object.hasOwn(recent, name)) return false;
    delete recent[name];
  });
  await moveHidden(name, null);
  return result;
}
