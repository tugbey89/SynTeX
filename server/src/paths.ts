import { existsSync, lstatSync, readFileSync, readlinkSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const PROJECTS_DIR = process.env.SYNTEX_PROJECTS ?? resolve(ROOT, 'projects');
export const WEB_DIST = process.env.SYNTEX_WEB_DIST ?? resolve(ROOT, 'web', 'dist');
/** Folder-based project templates (server/templates; next to the app's resources when installed). */
export const TEMPLATES_DIR = process.env.SYNTEX_TEMPLATES ?? resolve(ROOT, 'server', 'templates');

const IS_WINDOWS = process.platform === 'win32';
/** Windows and macOS (APFS, HFS+) file systems ignore case by default; Linux file systems don't. */
const CASE_INSENSITIVE_FS = IS_WINDOWS || process.platform === 'darwin';

/** Per-user settings folder: %APPDATA%\SynTeX on Windows, ~/.config/syntex on Linux and macOS. */
export const CONFIG_DIR = IS_WINDOWS
  ? join(process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), 'SynTeX')
  : join(homedir(), '.config', 'syntex');

/**
 * Folders outside the projects folder added with "Open folder" (name → absolute path).
 * The folders stay where they are; only the links are kept here.
 */
export const LINKS_FILE = process.env.SYNTEX_LINKS ?? join(CONFIG_DIR, 'linked-projects.json');

/** Compares file system paths; Windows and macOS paths are case-insensitive. */
export function samePath(a: string, b: string): boolean {
  return CASE_INSENSITIVE_FS ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/** Is `path` the folder `dir` itself or inside it? (".gitignore" isn't inside ".git".) */
export function isInside(path: string, dir: string): boolean {
  if (samePath(path, dir)) return true;
  const prefix = dir.endsWith(sep) ? dir : dir + sep;
  return samePath(path.slice(0, prefix.length), prefix);
}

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

/**
 * A compile output of the main file `main` ("main.tex" → .syntex/build/main.pdf). One in a folder
 * keeps that folder ("a/main.tex" → .syntex/build/a/main.pdf), so two main files of the same name
 * don't overwrite each other's PDF.
 */
export function buildOutput(dir: string, main: string, ext: string): string {
  return safeJoin(join(dir, BUILD_SUBDIR), main.replace(/\\/g, '/').replace(/\.tex$/i, ext));
}

const NAME_RE = /^[\p{L}\p{N}][\p{L}\p{N} ._-]*$/u;
/** Names Windows reserves for devices, with or without an extension (CON, nul.txt, COM1…). */
const RESERVED_RE = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;

export function isValidProjectName(name: string): boolean {
  return NAME_RE.test(name) && name.length <= 80 && !name.includes('..');
}

/** Stricter check for new project names, so the folder can also be created on Windows. */
export function isPortableProjectName(name: string): boolean {
  return isValidProjectName(name) && !/[. ]$/.test(name) && !RESERVED_RE.test(name);
}

/**
 * Checks a project-relative path ("figures/fig 1.png") for a file about to be created, so
 * projects stay usable on Windows, macOS and Linux alike. Existing files aren't checked.
 */
export function checkNewPath(rel: string) {
  for (const part of rel.split('/')) {
    if (!part || part === '.' || part === '..') continue;
    if (/[<>:"|?*\\\x00-\x1f]/.test(part)) {
      throw new HttpError(400, `"${part}" contains a character that isn't allowed in file names: < > : " | ? * \\`);
    }
    if (/[. ]$/.test(part)) throw new HttpError(400, `"${part}" can't end with a dot or a space`);
    if (RESERVED_RE.test(part)) throw new HttpError(400, `"${part}" is a reserved name on Windows`);
  }
}

export function projectDir(name: string): string {
  if (!isValidProjectName(name)) throw new HttpError(400, 'Invalid project name');
  const dir = resolve(PROJECTS_DIR, name);
  if (existsSync(dir)) return dir;
  const links = readLinks();
  const linked = Object.hasOwn(links, name) ? links[name] : undefined;
  if (linked) {
    if (existsSync(linked)) return linked;
    throw new HttpError(404, `Folder not found (it may have been moved or deleted): ${linked}`);
  }
  throw new HttpError(404, `Project not found: ${name}`);
}

/** Turns a path relative to the project into an absolute path; blocks escaping the project (including symlinks). */
export function safeJoin(base: string, rel: string): string {
  const resolvedBase = resolve(base);
  const full = resolve(resolvedBase, rel);
  if (!isInside(full, resolvedBase)) {
    throw new HttpError(400, 'Access outside the project is blocked');
  }
  let realBase: string | null = null;
  try {
    realBase = realpathSync(resolvedBase);
  } catch {
    realBase = null;
  }
  if (realBase !== null && full !== resolvedBase) {
    let cur = full;
    while (cur !== resolvedBase) {
      let st;
      try {
        st = lstatSync(cur);
      } catch {
        const parent = dirname(cur);
        if (parent === cur) break;
        cur = parent;
        continue;
      }
      let realCur: string;
      try {
        realCur = realpathSync(cur);
      } catch {
        // Dangling symlink: resolve its target relative to the real parent directory.
        if (st.isSymbolicLink()) {
          let parentReal = realBase;
          try {
            parentReal = realpathSync(dirname(cur));
          } catch {
            /* fall back to realBase */
          }
          realCur = resolve(parentReal, readlinkSync(cur));
        } else {
          throw new HttpError(400, 'Access outside the project is blocked');
        }
      }
      if (!isInside(realCur, realBase)) {
        throw new HttpError(400, 'Access outside the project is blocked');
      }
      break;
    }
  }
  return full;
}

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}
