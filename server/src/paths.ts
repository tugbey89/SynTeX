import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const PROJECTS_DIR = process.env.SYNTEX_PROJECTS ?? resolve(ROOT, 'projects');
export const WEB_DIST = process.env.SYNTEX_WEB_DIST ?? resolve(ROOT, 'web', 'dist');

/**
 * Folders outside the projects folder added with "Open folder" (name → absolute path).
 * The folders stay where they are; only the links are kept here.
 */
export const LINKS_FILE =
  process.env.SYNTEX_LINKS ?? join(homedir(), '.config', 'syntex', 'linked-projects.json');

export function readLinks(): Record<string, string> {
  try {
    const data = JSON.parse(readFileSync(LINKS_FILE, 'utf8')) as { projects?: Record<string, string> };
    return data.projects && typeof data.projects === 'object' ? data.projects : {};
  } catch {
    return {};
  }
}

/** Hidden folder holding build output (PDF, log, synctex). */
export const BUILD_SUBDIR = '.syntex/build';

const NAME_RE = /^[\p{L}\p{N}][\p{L}\p{N} ._-]*$/u;

export function isValidProjectName(name: string): boolean {
  return NAME_RE.test(name) && name.length <= 80 && !name.includes('..');
}

export function projectDir(name: string): string {
  if (!isValidProjectName(name)) throw new HttpError(400, 'Invalid project name');
  const dir = resolve(PROJECTS_DIR, name);
  if (existsSync(dir)) return dir;
  const linked = readLinks()[name];
  if (linked) {
    if (existsSync(linked)) return linked;
    throw new HttpError(404, `Folder not found (it may have been moved or deleted): ${linked}`);
  }
  throw new HttpError(404, `Project not found: ${name}`);
}

/** Turns a path relative to the project into an absolute path; blocks escaping the project. */
export function safeJoin(base: string, rel: string): string {
  const full = resolve(base, rel);
  if (full !== base && !full.startsWith(base + sep)) {
    throw new HttpError(400, 'Access outside the project is blocked');
  }
  return full;
}

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}
