import { existsSync } from 'node:fs';
import { cp, mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, posix, resolve, sep } from 'node:path';
import { parseBib, type BibEntry } from '../../../shared/bibtex.ts';
import { whenCompiled } from '../compiler.ts';
import { flushBeforeCompile, withoutEngine } from '../google/sync.ts';
import { linkFolder } from '../links.ts';
import { keepOriginal, recordVersion } from '../history.ts';
import { HttpError, PROJECTS_DIR, checkNewPath, isInside, isValidProjectName, readLinks, safeJoin, samePath } from '../paths.ts';
import { readTextFile, writeTextFile } from '../text.ts';
import { JOURNALS, introWordCount, sectionHeadings, type Check, type ConvertOptions, type JournalProfile } from './journals.ts';
import { maskComments, wordStats } from './latex.ts';
import { parseDraft, type Draft } from './parse.ts';
import { SKELETON_BIB, SKELETON_BIB_TEXT, isBlank, skeletonDraft } from './skeleton.ts';

export interface ConvertPreview {
  journal: { id: string; name: string; articleType: string; sources: string[] };
  draft: {
    sourceClass: string;
    title: string;
    authors: { name: string; affiliations: string[]; email?: string; corresponding: boolean }[];
    keywords: string[];
    abstractWords: number;
    bodyWords: number;
    figures: number;
    tables: number;
    bibFiles: string[];
  };
  checks: Check[];
  notes: string[];
  outputProject: string;
  /** Where the copy goes, for showing ("~/papers/paper-acsnano") */
  outputPath: string;
  outputExists: boolean;
  /** Suggested name for a new .tex file next to the main file ("main-acsnano.tex") */
  outputFile: string;
}

export function getJournal(id: string): JournalProfile {
  const j = JOURNALS.find((x) => x.id === id);
  if (!j) throw new HttpError(400, `Unknown journal: ${id}`);
  return j;
}

/** TeX finds \input and .bib files next to the main file: their project path. */
function besideMain(mainFile: string, rel: string): string {
  return posix.join(posix.dirname(mainFile.replace(/\\/g, '/')), rel);
}

/** Inlines \input/\include files (for analysis only). */
async function expandInputs(dir: string, mainFile: string, tex: string, depth = 0): Promise<string> {
  if (depth > 5) return tex;
  const re = /\\(?:input|include)\{([^}]+)\}/g;
  let out = '';
  let last = 0;
  const masked = maskComments(tex);
  for (const m of masked.matchAll(re)) {
    out += tex.slice(last, m.index);
    let rel = m[1].trim();
    if (!/\.tex$/.test(rel)) rel += '.tex';
    try {
      const sub = await readTextFile(safeJoin(dir, besideMain(mainFile, rel)));
      out += await expandInputs(dir, mainFile, sub, depth + 1);
    } catch {
      out += m[0];
    }
    last = m.index! + m[0].length;
  }
  return out + tex.slice(last);
}

async function loadBib(dir: string, mainFile: string, files: string[]): Promise<BibEntry[]> {
  const entries: BibEntry[] = [];
  for (const f of files) {
    try {
      entries.push(...parseBib(await readTextFile(safeJoin(dir, besideMain(mainFile, `${f}.bib`)))));
    } catch {
      /* if the file is missing, the checks report it as a missing citation */
    }
  }
  return entries;
}

function citeKeys(tex: string): string[] {
  const keys: string[] = [];
  for (const m of maskComments(tex).matchAll(/\\(?:[a-zA-Z]*cite[a-zA-Z]*|nocite)\*?(?:\[[^\]]*\]){0,2}\{([^}]*)\}/g)) {
    for (const k of m[1].split(',')) if (k.trim() && k.trim() !== '*') keys.push(k.trim());
  }
  return keys;
}

/** "<project>-<suffix>", or "<project>-<suffix>-look" for the journal look, so it doesn't replace the submission version. */
export function outputName(source: string, j: JournalProfile, look = false): string {
  // Longest suffixes first, so "prb-letter" wins over "prb"
  const known = [...JOURNALS.map((x) => x.suffix), 'nanolett', 'taslak'].sort((a, b) => b.length - a.length);
  return `${source.replace(new RegExp(`-(${known.join('|')})(-look)?$`), '')}-${j.suffix}${look ? '-look' : ''}`;
}

/** Names of the .bib files next to the main file (without ".bib"), sorted. */
async function bibsBesideMain(dir: string, mainFile: string): Promise<string[]> {
  try {
    const files = await readdir(dirname(safeJoin(dir, mainFile)));
    return files.filter((f) => /\.bib$/i.test(f)).map((f) => f.replace(/\.bib$/i, '')).sort();
  } catch {
    return [];
  }
}

export async function analyse(dir: string, mainFile: string, j: JournalProfile, options: ConvertOptions) {
  const text = await readTextFile(safeJoin(dir, mainFile));
  // An empty main file (a new project) gets the journal's skeleton instead of a conversion.
  const blank = isBlank(text);
  let draft: Draft;
  if (blank) {
    const bibs = await bibsBesideMain(dir, mainFile);
    draft = skeletonDraft(j, bibs.length ? bibs : [SKELETON_BIB]);
  } else {
    try {
      draft = parseDraft(text);
    } catch (e) {
      throw new HttpError(422, (e as Error).message);
    }
  }
  const fullBody = await expandInputs(dir, mainFile, draft.body);
  const stats = wordStats(fullBody);
  const bib = await loadBib(dir, mainFile, draft.bibFiles);
  const checks = j.check({
    draft,
    stats,
    abstractWords: wordStats(draft.abstract).text,
    bib,
    citeKeys: citeKeys(`${fullBody}\n${draft.abstract}`),
    headings: sectionHeadings(fullBody),
    introWords: introWordCount(fullBody),
    options,
  });
  return { draft, stats, checks, fullBody, blank };
}

/**
 * A skeleton cites references.bib when the project had no .bib file: makes it (empty) in the
 * folder that gets the main file, so the reference list compiles. An existing file is left alone.
 */
async function addSkeletonBib(dir: string, mainFile: string, draft: Draft) {
  if (!draft.bibFiles.includes(SKELETON_BIB)) return;
  const bib = safeJoin(dir, besideMain(mainFile, `${SKELETON_BIB}.bib`));
  if (existsSync(bib)) return;
  await mkdir(dirname(bib), { recursive: true });
  await writeFile(bib, SKELETON_BIB_TEXT, 'utf8');
}

export async function previewConversion(
  project: string,
  dir: string,
  mainFile: string,
  journalId: string,
  options: ConvertOptions,
): Promise<ConvertPreview> {
  const j = getJournal(journalId);
  const { draft, stats, checks } = await analyse(dir, mainFile, j, options);
  const { notes } = j.render(draft, options);
  const out = outputName(project, j, !!options.journalLook);
  return {
    journal: { id: j.id, name: j.name, articleType: j.articleType, sources: j.sources },
    draft: {
      sourceClass: draft.sourceClass,
      title: draft.title,
      authors: draft.authors.map((a) => ({
        name: a.name,
        affiliations: a.affiliations.map((i) => draft.affiliations[i]),
        email: a.email,
        corresponding: a.corresponding,
      })),
      keywords: draft.keywords,
      abstractWords: wordStats(draft.abstract).text,
      bodyWords: stats.text + stats.captions,
      figures: stats.figures,
      tables: stats.tables,
      bibFiles: draft.bibFiles,
    },
    checks: sortChecks(checks),
    notes: [...draft.notes, ...notes],
    outputProject: out,
    outputPath: displayPath(outputFolder(dir, out)),
    outputExists: existsSync(outputFolder(dir, out)),
    outputFile: besideMain(mainFile, `${outputName(posix.basename(mainFile.replace(/\\/g, '/'), '.tex'), j, !!options.journalLook)}.tex`),
  };
}

/**
 * Where the converted copy goes: next to the source folder, so a paper opened from elsewhere
 * ("Open folder") gets its journal version beside it; a project in the projects folder gets one
 * there too.
 */
export function outputFolder(dir: string, name: string): string {
  return resolve(dirname(dir), name);
}

/** "/home/a/papers/x" → "~/papers/x", for showing. */
function displayPath(path: string): string {
  const home = homedir();
  return isInside(path, home) && !samePath(path, home) ? `~${sep}${path.slice(home.length + 1)}` : path;
}

/** Moves a folder to the projects folder's .trash (copying when it's on another disk). */
async function toTrash(path: string) {
  const trash = join(PROJECTS_DIR, '.trash');
  await mkdir(trash, { recursive: true });
  const to = join(trash, `${basename(path)}_${new Date().toISOString().replace(/[:.]/g, '-')}`);
  try {
    await rename(path, to);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e;
    await cp(path, to, { recursive: true });
    await rm(path, { recursive: true, force: true });
  }
}

const ORDER = { error: 0, warning: 1, info: 2, ok: 3 };
const sortChecks = (c: Check[]) => [...c].sort((a, b) => ORDER[a.level] - ORDER[b.level]);

/**
 * Copies the project to a new project and rewrites the main file with the journal template.
 * The copy goes next to the source folder (see outputFolder); the source is unchanged. If the
 * target exists and overwrite is set, the old one is moved to the projects folder's .trash.
 */
export async function convertProject(
  project: string,
  dir: string,
  mainFile: string,
  journalId: string,
  options: ConvertOptions,
  overwrite: boolean,
) {
  const j = getJournal(journalId);
  const { draft, checks, blank } = await analyse(dir, mainFile, j, options);
  const { tex, notes } = j.render(draft, options);

  const name = outputName(project, j, !!options.journalLook);
  if (!isValidProjectName(name)) throw new HttpError(400, `Invalid output project name: ${name}`);
  const target = outputFolder(dir, name);
  if (samePath(target, dir)) throw new HttpError(400, 'Source and target project are the same');
  // In the projects folder it would hide a folder from elsewhere listed under the same name.
  if (samePath(dirname(target), resolve(PROJECTS_DIR)) && Object.hasOwn(readLinks(), name)) {
    throw new HttpError(409, `A project named "${name}" (a folder from elsewhere) is in the project list already; rename that one first.`);
  }
  const writeCopy = async () => {
    if (existsSync(target)) {
      if (!overwrite) throw new HttpError(409, `"${displayPath(target)}" already exists`);
      await toTrash(target);
    }
    await cp(dir, target, {
      recursive: true,
      // Build output and git history (possible in folders opened from elsewhere) aren't copied.
      filter: (src) => !isInside(src, join(dir, '.syntex')) && !isInside(src, join(dir, '.git')),
    });
    // The main file is rewritten under the same name; other files (figures, .bib, \inputs) are already copied.
    safeJoin(target, mainFile); // inside the copy
    writeTextFile(target, mainFile, tex);
    if (blank) await addSkeletonBib(target, mainFile, draft);
    await mkdir(join(target, '.syntex'), { recursive: true });
    await writeFile(
      join(target, '.syntex', 'config.json'),
      JSON.stringify(
        { main: mainFile, convertedFrom: { project, mainFile, journal: j.id, at: new Date().toISOString() } },
        null,
        2,
      ),
    );
  };
  if (existsSync(target)) {
    if (!overwrite) throw new HttpError(409, `"${displayPath(target)}" already exists`);
    await flushBeforeCompile(target, 10_000).catch(() => {});
    await withoutEngine(target, async () => {
      await whenCompiled(target);
      await writeCopy();
    });
  } else {
    await writeCopy();
  }
  // Next to a folder from elsewhere: added to the project list like "Open folder" (its name there may differ).
  const opened = samePath(dirname(target), resolve(PROJECTS_DIR)) ? name : await linkFolder(target);
  return { project: opened, path: displayPath(target), checks: sortChecks(checks), notes: [...draft.notes, ...notes] };
}

/**
 * Writes the converted text inside the project instead of a separate folder: to a new .tex file
 * (`file`, a project path; ".tex" is added when missing) or over the main file (`file` omitted).
 * The text that was there stays in the file's history.
 */
export async function convertInPlace(
  dir: string,
  mainFile: string,
  journalId: string,
  options: ConvertOptions,
  file: string | undefined,
  overwrite: boolean,
) {
  const j = getJournal(journalId);
  const { draft, checks, blank } = await analyse(dir, mainFile, j, options);
  const { tex, notes } = j.render(draft, options);

  let rel = mainFile;
  if (file !== undefined) {
    rel = file.trim().replace(/\\/g, '/').replace(/^\/+/, '');
    if (!rel || rel.endsWith('/')) throw new HttpError(400, 'Give a name for the new file');
    if (rel.split('/').some((part) => part.startsWith('.'))) throw new HttpError(400, "Names can't start with a dot");
    if (!/\.tex$/i.test(rel)) rel += '.tex';
    if (samePath(safeJoin(dir, rel), safeJoin(dir, mainFile))) {
      throw new HttpError(400, `${rel} is the main file: choose "Overwrite" to replace it`);
    }
  }
  const full = safeJoin(dir, rel);
  if (file !== undefined) {
    if (existsSync(full) && !overwrite) throw new HttpError(409, `${rel} already exists`);
    if (!existsSync(full)) checkNewPath(rel);
  }
  await mkdir(dirname(full), { recursive: true });
  if (existsSync(full)) {
    // History is a safety net: a failure there must not stop the conversion.
    await keepOriginal(dir, rel, full).catch(() => {});
    await recordVersion(dir, rel, await readTextFile(full), 'convert').catch(() => {});
  }
  writeTextFile(dir, rel, tex);
  if (blank) await addSkeletonBib(dir, rel, draft);
  await recordVersion(dir, rel, tex).catch(() => {});
  return { file: rel, checks: sortChecks(checks), notes: [...draft.notes, ...notes] };
}
