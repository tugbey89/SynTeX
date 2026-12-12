import { existsSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const PROJECTS_DIR = process.env.SYNTEX_PROJECTS ?? resolve(ROOT, 'projects');
export const WEB_DIST = process.env.SYNTEX_WEB_DIST ?? resolve(ROOT, 'web', 'dist');

/** Derleme çıktılarının (PDF, log, synctex) tutulduğu gizli klasör. */
export const BUILD_SUBDIR = '.syntex/build';

const NAME_RE = /^[\p{L}\p{N}][\p{L}\p{N} ._-]*$/u;

export function isValidProjectName(name: string): boolean {
  return NAME_RE.test(name) && name.length <= 80 && !name.includes('..');
}

export function projectDir(name: string): string {
  if (!isValidProjectName(name)) throw new HttpError(400, 'Geçersiz proje adı');
  const dir = resolve(PROJECTS_DIR, name);
  if (!existsSync(dir)) throw new HttpError(404, `Proje bulunamadı: ${name}`);
  return dir;
}

/** Proje içindeki göreli yolu mutlak yola çevirir; proje dışına çıkmayı engeller. */
export function safeJoin(base: string, rel: string): string {
  const full = resolve(base, rel);
  if (full !== base && !full.startsWith(base + sep)) {
    throw new HttpError(400, 'Proje dışına erişim engellendi');
  }
  return full;
}

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}
