import { existsSync } from 'node:fs';
import { cp, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { parseBib, type BibEntry } from '../../../shared/bibtex.ts';
import { HttpError, PROJECTS_DIR, isValidProjectName, safeJoin } from '../paths.ts';
import { JOURNALS, introWordCount, sectionHeadings, type Check, type ConvertOptions, type JournalProfile } from './journals.ts';
import { maskComments, wordStats } from './latex.ts';
import { parseDraft, type Draft } from './parse.ts';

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
  outputExists: boolean;
}

export function getJournal(id: string): JournalProfile {
  const j = JOURNALS.find((x) => x.id === id);
  if (!j) throw new HttpError(400, `Bilinmeyen dergi: ${id}`);
  return j;
}

/** \input/\include dosyalarını (yalnızca analiz için) içeriğe katar. */
async function expandInputs(dir: string, tex: string, depth = 0): Promise<string> {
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
      const sub = await readFile(safeJoin(dir, rel), 'utf8');
      out += await expandInputs(dir, sub, depth + 1);
    } catch {
      out += m[0];
    }
    last = m.index! + m[0].length;
  }
  return out + tex.slice(last);
}

async function loadBib(dir: string, files: string[]): Promise<BibEntry[]> {
  const entries: BibEntry[] = [];
  for (const f of files) {
    try {
      entries.push(...parseBib(await readFile(safeJoin(dir, `${f}.bib`), 'utf8')));
    } catch {
      /* dosya yoksa denetim "bulunmayan atıf" olarak raporlar */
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

export function outputName(source: string, j: JournalProfile): string {
  return `${source.replace(/-(prb|prb-letter|acsnano|nanolett|taslak)$/, '')}-${j.suffix}`;
}

export async function analyse(dir: string, mainFile: string, j: JournalProfile, options: ConvertOptions) {
  const text = await readFile(safeJoin(dir, mainFile), 'utf8');
  let draft: Draft;
  try {
    draft = parseDraft(text);
  } catch (e) {
    throw new HttpError(422, (e as Error).message);
  }
  const fullBody = await expandInputs(dir, draft.body);
  const stats = wordStats(fullBody);
  const bib = await loadBib(dir, draft.bibFiles);
  const checks = j.check({
    draft,
    stats,
    abstractWords: wordStats(draft.abstract).text,
    bib,
    citeKeys: citeKeys(fullBody + draft.abstract),
    headings: sectionHeadings(fullBody),
    introWords: introWordCount(fullBody),
    options,
  });
  return { draft, stats, checks, fullBody };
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
  const out = outputName(project, j);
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
    outputExists: existsSync(resolve(PROJECTS_DIR, out)),
  };
}

const ORDER = { error: 0, warning: 1, info: 2, ok: 3 };
const sortChecks = (c: Check[]) => [...c].sort((a, b) => ORDER[a.level] - ORDER[b.level]);

/**
 * Projeyi yeni bir projeye kopyalar ve ana dosyayı dergi şablonuyla yeniden yazar.
 * Kaynak proje değişmez. Hedef proje varsa ve overwrite istenmişse eskisi
 * projects/.trash altına taşınır (silinmez).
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
  const { draft, checks } = await analyse(dir, mainFile, j, options);
  const { tex, notes } = j.render(draft, options);

  const name = outputName(project, j);
  if (!isValidProjectName(name)) throw new HttpError(400, `Geçersiz çıktı proje adı: ${name}`);
  const target = resolve(PROJECTS_DIR, name);
  if (target === dir) throw new HttpError(400, 'Kaynak ve hedef proje aynı');
  if (existsSync(target)) {
    if (!overwrite) throw new HttpError(409, `"${name}" projesi zaten var`);
    const trash = join(PROJECTS_DIR, '.trash');
    await mkdir(trash, { recursive: true });
    await rename(target, join(trash, `${name}_${new Date().toISOString().replace(/[:.]/g, '-')}`));
  }

  await cp(dir, target, {
    recursive: true,
    filter: (src) => !src.startsWith(join(dir, '.syntex')),
  });
  // Ana dosya aynı adla yeniden yazılır; diğer dosyalar (şekiller, .bib, \input'lar) kopyalanmış olur.
  const mainOut = safeJoin(target, mainFile);
  await mkdir(dirname(mainOut), { recursive: true });
  await writeFile(mainOut, tex, 'utf8');
  await mkdir(join(target, '.syntex'), { recursive: true });
  await writeFile(
    join(target, '.syntex', 'config.json'),
    JSON.stringify(
      { main: mainFile, convertedFrom: { project, mainFile, journal: j.id, at: new Date().toISOString() } },
      null,
      2,
    ),
  );
  return { project: name, checks: sortChecks(checks), notes: [...draft.notes, ...notes] };
}
