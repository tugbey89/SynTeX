import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { HttpError } from './paths.ts';

/**
 * File history: versions of a project's text files, kept in <project>/.syntex/history/<file>/.
 *
 * Saving writes an "auto" version, but saves within GAP_MS of the newest auto version replace it,
 * so typing with auto-compile on gives one version every few minutes rather than one per save.
 * The first save of a file also keeps what was on disk before ("original"). "manual" versions are
 * saved with the History dialog's button, and "restore" versions hold the text that was replaced
 * by a restore. "conflict" versions keep a text that Google Drive sync couldn't merge, and "convert"
 * versions the text that a journal conversion wrote over. Only auto versions are merged.
 */
export type VersionKind = 'auto' | 'manual' | 'original' | 'restore' | 'conflict' | 'convert';

export interface Version {
  id: string;
  kind: VersionKind;
  /** Last written (ms since epoch) */
  time: number;
  size: number;
  lines: number;
}

export const GAP_MS = 5 * 60 * 1000;
const MAX_AUTO = 150;
const MAX_SIZE = 2_000_000;
const ID_RE = /^(\d{13})-(auto|manual|original|restore|conflict|convert)$/;

/** Text files with history. */
export const HISTORY_EXT = /\.(tex|bib|cls|sty|bst|txt|md)$/i;

function historyDir(projectDir: string, rel: string): string {
  // "chapters/intro.tex" → "chapters__intro.tex": one flat folder per file
  return join(projectDir, '.syntex', 'history', rel.replace(/[\\/]/g, '__'));
}

async function entries(dir: string): Promise<{ id: string; kind: VersionKind; start: number; time: number; size: number }[]> {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const name of await readdir(dir)) {
    const m = ID_RE.exec(name);
    if (!m) continue;
    const s = await stat(join(dir, name));
    out.push({ id: name, kind: m[2] as VersionKind, start: Number(m[1]), time: s.mtimeMs, size: s.size });
  }
  return out.sort((a, b) => b.time - a.time || b.start - a.start);
}

/** A unique id for a new version. */
function newId(existing: Set<string>, kind: VersionKind, now: number): string {
  let t = now;
  while (existing.has(`${t}-${kind}`)) t++;
  return `${t}-${kind}`;
}

/**
 * Records a version of a file. Returns the version written, or null when nothing changed
 * (the newest version already has this text) or the file is too large.
 */
export async function recordVersion(
  projectDir: string,
  rel: string,
  content: string,
  kind: VersionKind = 'auto',
  now = Date.now(),
): Promise<string | null> {
  if (!HISTORY_EXT.test(rel) || content.length > MAX_SIZE) return null;
  const dir = historyDir(projectDir, rel);
  const list = await entries(dir);
  const newest = list[0];
  if (newest && (await readFile(join(dir, newest.id), 'utf8')) === content && (kind === 'auto' || newest.kind === kind)) {
    return null;
  }
  await mkdir(dir, { recursive: true });
  if (kind === 'auto' && newest?.kind === 'auto' && now - newest.start < GAP_MS) {
    await writeFile(join(dir, newest.id), content, 'utf8');
    const d = new Date(now);
    await utimes(join(dir, newest.id), d, d);
    return newest.id;
  }
  const id = newId(new Set(list.map((e) => e.id)), kind, now);
  await writeFile(join(dir, id), content, 'utf8');
  const d = new Date(now);
  await utimes(join(dir, id), d, d);
  // Keep the newest MAX_AUTO automatic versions; manual, original and restore versions stay.
  const autos = list.filter((e) => e.kind === 'auto');
  for (const old of autos.slice(MAX_AUTO - 1)) await rm(join(dir, old.id), { force: true });
  return id;
}

/**
 * Called before a save overwrites a file: on the first save with history, keeps the text that was
 * on disk (written outside SynTeX or before history existed) as the "original" version.
 */
export async function keepOriginal(projectDir: string, rel: string, fullPath: string, now = Date.now()) {
  if (!HISTORY_EXT.test(rel) || !existsSync(fullPath)) return;
  if ((await entries(historyDir(projectDir, rel))).length) return;
  const old = await readFile(fullPath, 'utf8');
  await recordVersion(projectDir, rel, old, 'original', now - 1);
}

export async function listVersions(projectDir: string, rel: string): Promise<Version[]> {
  const dir = historyDir(projectDir, rel);
  const list = await entries(dir);
  return Promise.all(
    list.map(async (e) => {
      const text = await readFile(join(dir, e.id), 'utf8');
      return { id: e.id, kind: e.kind, time: e.time, size: e.size, lines: text.split('\n').length };
    }),
  );
}

export async function readVersion(projectDir: string, rel: string, id: string): Promise<string> {
  if (!ID_RE.test(id)) throw new HttpError(400, 'Invalid version');
  const full = join(historyDir(projectDir, rel), id);
  if (!existsSync(full)) throw new HttpError(404, 'Version not found');
  return readFile(full, 'utf8');
}

/** Keeps a file's history when it's renamed. */
export async function moveHistory(projectDir: string, from: string, to: string) {
  const a = historyDir(projectDir, from);
  const b = historyDir(projectDir, to);
  if (!existsSync(a) || existsSync(b)) return;
  await rename(a, b);
}
