import { existsSync, renameSync } from 'node:fs';
import { mkdir, readFile, readdir, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { HttpError } from './paths.ts';
import { readTextFile, toLF } from './text.ts';

/**
 * File history: versions of a project's text files, kept in <project>/.syntex/history/<file>/.
 *
 * Saving writes an "auto" version, but saves within GAP_MS of the newest auto version replace it,
 * so typing with auto-compile on gives one version every few minutes rather than one per save.
 * A save also keeps what was on disk before when no version has it ("original"): the file as it was
 * before SynTeX first saved it, or as another program left it. "manual" versions are
 * saved with the History dialog's button, and "restore" versions hold the text that was replaced
 * by a restore. "conflict" versions keep a text that Google Drive sync couldn't merge, and "convert"
 * versions the text that a journal conversion wrote over, "agent" versions the text that an agent
 * working from the AI assistant changed, "replace" versions the text before a replace across the
 * project. Only auto versions are merged.
 */
export type VersionKind = 'auto' | 'manual' | 'original' | 'restore' | 'conflict' | 'convert' | 'agent' | 'replace';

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
const ID_RE = /^(\d{13})-(auto|manual|original|restore|conflict|convert|agent|replace)$/;

/** Text files with history. */
export const HISTORY_EXT = /\.(tex|bib|cls|sty|bst|txt|md)$/i;

/**
 * One flat folder per file: "chapters/intro.tex" → "chapters%2Fintro.tex" ("%" itself is "%25"),
 * so no two files share a folder. Folders named the earlier way ("chapters__intro.tex", which a
 * file of that name in the project's top folder would also have had) are renamed on first use.
 */
function historyDir(projectDir: string, rel: string): string {
  const root = join(projectDir, '.syntex', 'history');
  const path = rel.replace(/\\/g, '/');
  const dir = join(root, path.replace(/%/g, '%25').replace(/\//g, '%2F'));
  const legacyName = path.replace(/\//g, '__');
  const legacy = join(root, legacyName);
  if (legacy !== dir && !existsSync(dir) && existsSync(legacy) && !existsSync(join(projectDir, legacyName))) {
    try {
      renameSync(legacy, dir);
    } catch {
      /* in use: the old folder is used again next time */
    }
  }
  return dir;
}

async function entries(dir: string): Promise<{ id: string; kind: VersionKind; start: number; time: number; size: number }[]> {
  if (!existsSync(dir)) return [];
  const found = (await readdir(dir)).map((name) => [name, ID_RE.exec(name)] as const).filter(([, m]) => m);
  const out = await Promise.all(
    found.map(async ([name, m]) => {
      const s = await stat(join(dir, name)).catch(() => null);
      if (!s) return null;
      return { id: name, kind: m![2] as VersionKind, start: Number(m![1]), time: s.mtimeMs, size: s.size };
    }),
  );
  return out
    .filter((x): x is NonNullable<typeof x> => x !== null)
    .sort((a, b) => b.time - a.time || b.start - a.start);
}

/** Line counts of versions already read (path → size, time, lines), so the list doesn't reread them all. */
const lineCounts = new Map<string, { size: number; time: number; lines: number }>();
const MAX_LINE_COUNTS = 5000;

interface Named {
  id: string;
  kind: VersionKind;
  start: number;
}

/**
 * The versions by name, newest first, without looking at each file (a save happens every few seconds
 * while typing). Ids start with the time the version was made, and only the newest one is ever updated.
 */
async function named(dir: string): Promise<Named[]> {
  if (!existsSync(dir)) return [];
  const out: Named[] = [];
  for (const id of await readdir(dir)) {
    const m = ID_RE.exec(id);
    if (m) out.push({ id, kind: m[2] as VersionKind, start: Number(m[1]) });
  }
  return out.sort((a, b) => b.start - a.start);
}

/** An id for a new version, with a time of its own. */
function newId(existing: Named[], kind: VersionKind, now: number): string {
  let t = now;
  while (existing.some((e) => e.start === t)) t++;
  return `${t}-${kind}`;
}

const versionText = async (dir: string, id: string) => toLF(await readFile(join(dir, id), 'utf8'));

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
  const list = await named(dir);
  const newest = list[0];
  if (newest && (kind === 'auto' || newest.kind === kind) && (await versionText(dir, newest.id)) === toLF(content)) {
    return null;
  }
  await mkdir(dir, { recursive: true });
  if (kind === 'auto' && newest?.kind === 'auto' && now - newest.start < GAP_MS) {
    await writeFile(join(dir, newest.id), content, 'utf8');
    const d = new Date(now);
    await utimes(join(dir, newest.id), d, d);
    return newest.id;
  }
  const id = newId(list, kind, now);
  await writeFile(join(dir, id), content, 'utf8');
  const d = new Date(now);
  await utimes(join(dir, id), d, d);
  // Keep the newest MAX_AUTO automatic versions; manual, original and restore versions stay.
  if (kind === 'auto') {
    const autos = list.filter((e) => e.kind === 'auto');
    for (const old of autos.slice(MAX_AUTO - 1)) await rm(join(dir, old.id), { force: true });
  }
  return id;
}

/**
 * Called before a save overwrites a file: keeps the text on disk as an "original" version when no
 * version has it (it was written before history existed, or by another program since the last save).
 */
export async function keepOriginal(projectDir: string, rel: string, fullPath: string, now = Date.now()) {
  if (!HISTORY_EXT.test(rel) || !existsSync(fullPath)) return;
  const dir = historyDir(projectDir, rel);
  const onDisk = await readTextFile(fullPath);
  const list = await named(dir);
  // Nearly always the newest version is what's on disk. Otherwise (a version saved with text that
  // wasn't saved to the file) look for it among the others; its size says which are worth reading.
  if (list.length && (await versionText(dir, list[0].id)) === onDisk) return;
  const size = Buffer.byteLength(onDisk);
  const sizes = await Promise.all(list.slice(1).map((e) => stat(join(dir, e.id)).then((s) => s.size, () => -1)));
  for (const [i, e] of list.slice(1).entries()) {
    if (sizes[i] >= size && (await versionText(dir, e.id)) === onDisk) return;
  }
  await recordVersion(projectDir, rel, onDisk, 'original', now - 1);
}

export async function listVersions(projectDir: string, rel: string): Promise<Version[]> {
  const dir = historyDir(projectDir, rel);
  const list = await entries(dir);
  const out = await Promise.all(
    list.map(async (e) => {
      const full = join(dir, e.id);
      const known = lineCounts.get(full);
      let lines = known && known.size === e.size && known.time === e.time ? known.lines : -1;
      if (lines < 0) {
        const buf = await readFile(full).catch(() => null);
        if (!buf) return null;
        lines = countLines(buf);
        if (lineCounts.size >= MAX_LINE_COUNTS) lineCounts.clear();
        lineCounts.set(full, { size: e.size, time: e.time, lines });
      }
      return { id: e.id, kind: e.kind, time: e.time, size: e.size, lines };
    }),
  );
  return out.filter((v): v is Version => v !== null);
}

/** Lines in a UTF-8 text, counted on its bytes ("\n" is never part of another character). */
function countLines(buf: Buffer): number {
  let n = 1;
  for (let i = buf.indexOf(10); i >= 0; i = buf.indexOf(10, i + 1)) n++;
  return n;
}

export async function readVersion(projectDir: string, rel: string, id: string): Promise<string> {
  if (!ID_RE.test(id)) throw new HttpError(400, 'Invalid version');
  const full = join(historyDir(projectDir, rel), id);
  if (!existsSync(full)) throw new HttpError(404, 'Version not found');
  return versionText(historyDir(projectDir, rel), id);
}

/** Keeps a file's history when it's renamed. */
export async function moveHistory(projectDir: string, from: string, to: string) {
  const a = historyDir(projectDir, from);
  const b = historyDir(projectDir, to);
  if (!existsSync(a) || existsSync(b)) return;
  await rename(a, b);
}
