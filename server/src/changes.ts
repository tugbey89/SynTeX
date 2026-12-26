/** "Marked changes": a PDF of the paper with what changed since an earlier version (for reviewers). */
import { writeFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { markChanges, type MarkLevel, type MarkResult } from '../../shared/markChanges.ts';
import { documentFiles, flatten } from '../../shared/project.ts';
import { listVersions, readVersion, type Version } from './history.ts';
import { HttpError, checkNewPath, safeJoin } from './paths.ts';
import { buildPackage, compileApart, reader } from './submission.ts';

/** A moment to compare with: a saved version of one of the paper's files */
export interface ChangePoint extends Version {
  file: string;
}

/** Versions that were the file's text at some time (a sync conflict's other text never was) */
const REAL = (v: Version) => v.kind !== 'conflict';

/** Saved versions of the main file and the files it brings in, newest first. */
export async function changePoints(dir: string, main: string, paths: string[]): Promise<ChangePoint[]> {
  const docs = documentFiles(main, reader(dir, paths));
  const lists = await Promise.all(docs.map(async (d) => (await listVersions(dir, d.path)).filter(REAL).map((v) => ({ ...v, file: d.path }))));
  return lists.flat().sort((a, b) => b.time - a.time);
}

/** A file's text at a moment: its newest version until then. */
async function textAt(dir: string, file: string, time: number, now: string): Promise<string> {
  const versions = (await listVersions(dir, file)).filter(REAL);
  // Not changed in SynTeX since: it was as it is now
  if (!versions.length) return now;
  const then = versions.find((v) => v.time <= time) ?? versions.at(-1)!;
  return readVersion(dir, file, then.id);
}

export type CompareWith = { time: number } | { file: string };

export interface ChangesResult {
  /** The PDF and its source in the project folder */
  path: string;
  tex: string;
  full: string;
  added: number;
  deleted: number;
  /** full: everything is shown; otherwise what had to be left out to get a PDF */
  level: MarkLevel;
}

/** The earlier version of the whole paper, as one text */
export async function oldText(dir: string, main: string, read: (path: string) => string | null, against: CompareWith): Promise<string> {
  if ('file' in against) {
    if (read(against.file) === null) throw new HttpError(404, `${against.file} isn't in the project`);
    return flatten(against.file, read).text;
  }
  // Files the earlier version brought in are found while reading it, so go on until nothing new turns up
  const texts = new Map<string, string>();
  for (;;) {
    const wanted = new Set<string>([main]);
    flatten(main, (p) => {
      const now = read(p);
      if (now !== null) wanted.add(p);
      return texts.get(p) ?? now;
    });
    const next = [...wanted].filter((p) => !texts.has(p));
    if (!next.length) break;
    for (const p of next) texts.set(p, await textAt(dir, p, against.time, read(p)!));
  }
  return flatten(main, (p) => texts.get(p) ?? null).text;
}

export async function changesPdf(dir: string, project: string, main: string, paths: string[], against: CompareWith): Promise<ChangesResult> {
  const plan = buildPackage(dir, project, main, paths, { oneFile: true });
  const old = await oldText(dir, main, reader(dir, paths), against);
  const current = plan.data.find((f) => f.name === plan.main)!.data.toString('utf8');

  let first: MarkResult | null = null;
  let problem = '';
  for (const level of ['full', 'plain-deletions', 'additions'] as MarkLevel[]) {
    let marked: MarkResult;
    try {
      marked = markChanges(old, current, level);
    } catch (e) {
      throw new HttpError(422, (e as Error).message);
    }
    first ??= marked;
    if (!first.added && !first.deleted) throw new HttpError(422, 'The text of the paper is the same as in that version.');
    const files = plan.data.map((f) => (f.name === plan.main ? { name: f.name, data: Buffer.from(marked.tex, 'utf8') } : f));
    const pdf = await compileApart(files, plan.main, (r, data) => {
      const error = r.diagnostics.find((d) => d.severity === 'error');
      if (error) problem = error.message;
      return r.ok ? data : null;
    });
    if (!pdf) continue;
    const base = basename(main).replace(/\.tex$/, '');
    const name = `${base === 'main' ? project : base}-changes`;
    checkNewPath(`${name}.pdf`);
    const full = safeJoin(dir, `${name}.pdf`);
    await writeFile(full, pdf);
    return { path: `${name}.pdf`, tex: marked.tex, full, added: first.added, deleted: first.deleted, level };
  }
  throw new HttpError(422, `The marked version doesn't compile: ${problem || 'see whether the paper itself compiles'}`);
}
