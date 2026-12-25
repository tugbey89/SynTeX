// Opening folders outside the projects folder as projects ("Open folder").
import { existsSync } from 'node:fs';
import { mkdir, readdir, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, parse, resolve } from 'node:path';
import { writeJson } from './jsonFile.ts';
import { HttpError, LINKS_FILE, PROJECTS_DIR, isInside, isValidProjectName, readLinks, samePath } from './paths.ts';

export interface ProjectInfo {
  name: string;
  /** Where the folder is on disk. */
  path: string;
  /** true: outside the projects folder, added with "Open folder". */
  linked: boolean;
  /** The linked folder is no longer there. */
  missing?: boolean;
}

let linksQueue: Promise<unknown> = Promise.resolve();
export function updateLinks<T>(fn: (links: Record<string, string>) => T | Promise<T>): Promise<T> {
  const run = linksQueue.then(async () => {
    const links = readLinks();
    const res = await fn(links);
    await writeJson(LINKS_FILE, { projects: links });
    return res;
  });
  linksQueue = run.catch(() => {});
  return run;
}

export const writeLinks = (projects: Record<string, string>) => {
  const run = linksQueue.then(() => writeJson(LINKS_FILE, { projects }));
  linksQueue = run.catch(() => {});
  return run;
};

export async function listProjects(): Promise<ProjectInfo[]> {
  await mkdir(PROJECTS_DIR, { recursive: true });
  const entries = await readdir(PROJECTS_DIR, { withFileTypes: true });
  const out: ProjectInfo[] = entries
    .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
    .map((e) => ({ name: e.name, path: resolve(PROJECTS_DIR, e.name), linked: false }));
  const managed = new Set(out.map((p) => p.name));
  for (const [name, path] of Object.entries(readLinks())) {
    if (managed.has(name)) continue; // a managed project with the same name wins
    out.push({ name, path, linked: true, ...(existsSync(path) ? {} : { missing: true }) });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** Makes a folder name a valid project name: "Paper (final)!" → "Paper -final--" → "Paper -final". */
export function nameFromFolder(folder: string): string {
  const cleaned = basename(folder)
    .normalize('NFC')
    .replace(/[^\p{L}\p{N} ._-]/gu, '-')
    .replace(/\.{2,}/g, '.')
    .replace(/^[^\p{L}\p{N}]+/u, '')
    .replace(/[-. ]+$/u, '')
    .slice(0, 70);
  return cleaned || 'folder';
}

/**
 * Adds the folder to the project list and returns the project name. If the folder is
 * already in the projects folder or was added before, returns the existing name.
 */
export async function linkFolder(input: string): Promise<string> {
  const raw = (input ?? '').trim();
  if (!raw || !isAbsolute(raw)) {
    const example =
      process.platform === 'win32'
        ? 'C:\\Users\\name\\papers\\new-paper'
        : process.platform === 'darwin'
          ? '/Users/name/papers/new-paper'
          : '/home/name/papers/new-paper';
    throw new HttpError(400, `Enter the full path of the folder (e.g. ${example})`);
  }
  let path: string;
  try {
    path = await realpath(raw);
  } catch {
    throw new HttpError(404, `Folder not found: ${raw}`);
  }
  if (!(await stat(path)).isDirectory()) throw new HttpError(400, 'This isn\'t a folder');
  if (samePath(path, parse(path).root) || samePath(path, homedir())) {
    throw new HttpError(400, 'This folder is too broad to open as a project; pick the paper\'s own folder.');
  }

  await mkdir(PROJECTS_DIR, { recursive: true });
  const managedRoot = await realpath(PROJECTS_DIR);
  if (samePath(path, managedRoot)) throw new HttpError(400, 'This is the projects folder itself; pick a project inside it.');
  if (isInside(managedRoot, path)) {
    throw new HttpError(400, 'This folder contains the SynTeX projects folder; pick the paper\'s own folder.');
  }
  if (samePath(dirname(path), managedRoot) && isValidProjectName(basename(path))) return basename(path);

  return updateLinks((links) => {
    const known = Object.entries(links).find(([, p]) => samePath(p, path));
    if (known) return known[0];

    const base = nameFromFolder(path);
    const taken = (n: string) => Object.hasOwn(links, n) || existsSync(resolve(PROJECTS_DIR, n));
    let name = base;
    for (let i = 2; taken(name); i++) name = `${base}-${i}`;
    if (!isValidProjectName(name)) throw new HttpError(400, `Couldn't derive a valid project name from the folder name: ${name}`);

    links[name] = path;
    return name;
  });
}

/** Removes the folder from the list; doesn't touch the folder or its files. */
export async function unlinkProject(name: string) {
  await updateLinks((links) => {
    if (!Object.hasOwn(links, name)) throw new HttpError(404, 'This project isn\'t a folder added with "Open folder"');
    delete links[name];
  });
}
