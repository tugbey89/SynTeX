/**
 * Checks whether the cited papers say what the sentences citing them say.
 *
 * The cited papers' PDFs are in a folder next to the .tex file (pdf_of_references). The interface
 * reads their text with the PDF reader it already has, so no program has to be installed for it;
 * the text is kept here, in .syntex/sources. A paper without a PDF is checked against its abstract.
 * Results are in .syntex/citations.json. Neither the .tex nor the .bib files are changed.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  MIN_TEXT,
  SourceText,
  citeNumbers,
  pdfFolder,
  relevance,
  searchWords,
  unbreak,
  type CitedWork,
  type SourcePdf,
  type Verdict,
} from '../../shared/citeCheck.ts';
import { checkSource, findClaims, findEvidence, pickSources, planSearch, type CheckedPlace, type SourcePart } from './ai/citeCheck.ts';
import { searchWorks, type FoundWork } from './literature.ts';
import { writeJson } from './jsonFile.ts';
import { HttpError, buildOutput, safeJoin } from './paths.ts';
import { referenceDetails } from './references.ts';

export interface PlaceResult {
  /** The sentence as it was when it was checked: a changed one has to be checked again */
  sentence: string;
  verdict: Verdict;
  /** What the source is cited for there, and what it says about it */
  purpose: string;
  reason: string;
  /** The source's own words (never the AI's), and their page; empty when nothing in it shows it */
  quote: string;
  page: number | null;
}

export interface SourceResult {
  at: number;
  basis: 'pdf' | 'abstract';
  /** The PDF it was checked against */
  pdf: string | null;
  /** Only the pages about these sentences were read, as the source is long */
  partial?: { read: number; pages: number };
  places: PlaceResult[];
}

interface Saved {
  /** PDFs the user chose for a key; null: none of the PDFs is this source */
  pdfs: Record<string, string | null>;
  results: Record<string, SourceResult>;
  /** Of each document: the sentences that need a citation and have none */
  claims: Record<string, { at: number; items: Claim[] }>;
  /** Sentences the user said need none */
  fine: string[];
}

export interface Claim {
  sentence: string;
  reason: string;
}

const savedFile = (dir: string) => join(dir, '.syntex', 'citations.json');
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

async function readSaved(dir: string): Promise<Saved> {
  try {
    const s = JSON.parse(await readFile(savedFile(dir), 'utf8')) as Partial<Saved>;
    return { pdfs: isObject(s.pdfs) ? s.pdfs : {}, results: isObject(s.results) ? s.results : {}, claims: isObject(s.claims) ? s.claims : {}, fine: Array.isArray(s.fine) ? s.fine : [] } as Saved;
  } catch {
    return { pdfs: {}, results: {}, claims: {}, fine: [] };
  }
}

/** Changes are made one after another: sources are checked at the same time and mustn't undo each other. */
const queue = new Map<string, Promise<unknown>>();
function change(dir: string, fn: (s: Saved) => void): Promise<void> {
  const done = (queue.get(dir) ?? Promise.resolve()).then(async () => {
    const s = await readSaved(dir);
    fn(s);
    await writeJson(savedFile(dir), s, 0o644);
  });
  queue.set(dir, done.catch(() => {}));
  return done;
}

// --- The PDFs' text --------------------------------------------------------------------

interface StoredText {
  path: string;
  size: number;
  mtime: number;
  pages: string[];
}

const MAX_PAGES = 1500;
const MAX_CHARS = 12_000_000;
const textFile = (dir: string, path: string) => join(dir, '.syntex', 'sources', `${createHash('sha1').update(path).digest('hex')}.json`);

/** What the list shows of each text, so the files aren't all read again every time it's asked for */
const known = new Map<string, { size: number; mtime: number; head: string[]; chars: number; pages: number }>();

async function storedText(dir: string, pdf: { path: string; size: number; mtime: number }): Promise<string[] | null> {
  try {
    const t = JSON.parse(await readFile(textFile(dir, pdf.path), 'utf8')) as StoredText;
    return t.size === pdf.size && t.mtime === pdf.mtime && Array.isArray(t.pages) ? t.pages : null;
  } catch {
    return null;
  }
}

const summary = (pages: string[]) => ({
  head: pages.slice(0, 2).map((p) => p.slice(0, 6000)),
  chars: pages.reduce((n, p) => n + p.replace(/\s+/g, '').length, 0),
  pages: pages.length,
});

type Listed = { path: string; size: number; mtime: number };

/** The folder of PDFs, the PDFs in it, the choices made and the results so far. */
export async function citationState(dir: string, main: string, files: Listed[], folders: string[]) {
  const folder = pdfFolder(main, folders);
  const pdfs = await Promise.all(
    files
      .filter((f) => folder.exists && f.path.startsWith(`${folder.path}/`) && /\.pdf$/i.test(f.path))
      .map(async ({ path, size, mtime }): Promise<SourcePdf> => {
        const id = textFile(dir, path);
        let k = known.get(id);
        if (!k || k.size !== size || k.mtime !== mtime) {
          const pages = await storedText(dir, { path, size, mtime });
          if (!pages) return { path, size, mtime, head: null, chars: 0, pages: 0 };
          known.set(id, (k = { size, mtime, ...summary(pages) }));
        }
        return { path, size, mtime, head: k.head, chars: k.chars, pages: k.pages };
      }),
  );
  const saved = await readSaved(dir);
  const [aux, tex] = await Promise.all([buildOutput(dir, main, '.aux'), safeJoin(dir, main)].map((p) => readFile(p, 'utf8').catch(() => '')));
  return { folder, pdfs, chosen: saved.pdfs, results: saved.results, numbers: citeNumbers(aux, tex), claims: saved.claims[main] ?? null, fine: saved.fine };
}

/** Size and time of a PDF of the project, in whole ms as the file list has them */
async function pdfStat(dir: string, path: unknown): Promise<Listed> {
  if (typeof path !== 'string' || !/\.pdf$/i.test(path) || path.split(/[\\/]/).some((p) => p.startsWith('.'))) throw new HttpError(400, 'A PDF of the project is required');
  const st = await stat(safeJoin(dir, path)).catch(() => null);
  if (!st?.isFile()) throw new HttpError(404, `${path} not found`);
  return { path, size: st.size, mtime: Math.round(st.mtimeMs) };
}

const isText = (pages: unknown): pages is string[] =>
  Array.isArray(pages) && pages.length <= MAX_PAGES && pages.every((p) => typeof p === 'string') && pages.reduce((n: number, p: string) => n + p.length, 0) <= MAX_CHARS;

/** Keeps the text the interface read from a PDF. */
export async function keepText(dir: string, body: { path?: unknown; size?: unknown; mtime?: unknown; pages?: unknown } | undefined) {
  const pdf = await pdfStat(dir, body?.path);
  if (body?.size !== pdf.size || body?.mtime !== pdf.mtime) throw new HttpError(409, 'The PDF changed in the meantime');
  const pages = body.pages;
  if (!isText(pages)) throw new HttpError(400, 'The text of its pages is required, and not more than a book’s');
  const file = textFile(dir, pdf.path);
  await mkdir(join(dir, '.syntex', 'sources'), { recursive: true });
  await writeFile(file, JSON.stringify({ ...pdf, pages } satisfies StoredText));
  const s = summary(pages);
  known.set(file, { size: pdf.size, mtime: pdf.mtime, ...s });
  return { ...pdf, ...s } satisfies SourcePdf;
}

/** The user's own choice of a source's PDF; null: it has none here; undefined: found by itself again. */
export async function choosePdf(dir: string, key: unknown, path: unknown) {
  if (typeof key !== 'string' || !key || key === '__proto__') throw new HttpError(400, 'key is required');
  if (path !== null && path !== undefined) await pdfStat(dir, path);
  await change(dir, (s) => {
    if (path === undefined) delete s.pdfs[key];
    else s.pdfs[key] = path as string | null;
  });
}

// --- Checking one source ---------------------------------------------------------------------

/** About what fits in an agent's command line; a paper of ten pages is shorter */
const MAX_SOURCE = 80_000;
const MAX_PLACES = 60;
/** Results kept per source; the oldest go */
const MAX_KEPT = 200;

/** A page without its reference list: it says nothing itself, and its titles look like statements. */
function withoutReferences(pages: string[]): string[] {
  return pages.map((p, i) => {
    const m = i > 0 ? /^[ \t]*(?:\d+\.?[ \t]+)?(?:references(?: and notes)?|bibliography|literature cited)[ \t]*:?[ \t]*$/im.exec(p) : null;
    return m ? p.slice(0, m.index) : p;
  });
}

/** The whole text, or of a long one the first page and those that have most to do with the sentences. */
export function partsFor(pages: string[], sentences: string[], max = MAX_SOURCE): { parts: SourcePart[]; partial?: { read: number; pages: number } } {
  const parts = withoutReferences(pages)
    .map((text, i) => ({ page: i + 1, text: unbreak(text) }))
    .filter((p) => p.text);
  if (parts.reduce((n, p) => n + p.text.length, 0) <= max) return { parts };
  const words = searchWords(sentences.join(' '));
  const ranked = parts.slice(1).map((p) => ({ p, score: relevance(p.text, words) })).sort((a, b) => b.score - a.score || a.p.page - b.p.page);
  const first = parts[0] && { ...parts[0], text: parts[0].text.slice(0, max / 2) };
  const chosen = first ? [first] : [];
  let used = first?.text.length ?? 0;
  for (const { p } of ranked) {
    if (used + p.text.length > max) continue;
    chosen.push(p);
    used += p.text.length;
  }
  chosen.sort((a, b) => a.page - b.page);
  return { parts: chosen, partial: { read: chosen.length, pages: pages.length } };
}

export interface CheckInput {
  work: CitedWork;
  /** The sentences citing it, as citePlaces() gives them */
  places: { sentence: string; before: string; after: string }[];
  /** Its PDF, when there is one */
  pdf: string | null;
}

type Place = CheckInput['places'][number];
const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;
const isPlace = (p: Place | undefined) => str(p?.sentence, 20_000) && str(p.before, 5000) && str(p.after, 5000);

/** null: there's neither a readable PDF nor an abstract, so nothing to check against */
export async function checkCitation(dir: string, input: CheckInput | undefined, signal?: AbortSignal): Promise<SourceResult | null> {
  const work = input?.work;
  if (!work || !str(work.key, 300) || !work.key || work.key === '__proto__' || !str(work.title, 2000)) throw new HttpError(400, 'A source is required');
  const places = Array.isArray(input.places) ? input.places : [];
  if (!places.length || places.length > MAX_PLACES || !places.every(isPlace)) throw new HttpError(400, 'The sentences citing it are required');
  const pages = input.pdf ? await textOf(dir, input.pdf) : null;
  const judged = await judge(work, places, pages, signal);
  if (!judged) return null;
  const result: SourceResult = { at: Date.now(), pdf: judged.basis === 'pdf' ? input.pdf : null, ...judged };
  signal?.throwIfAborted();
  // Sentences checked earlier against the same text (in another document of the project, say) keep their results
  await change(dir, (s) => {
    const old = s.results[work.key];
    const now = new Set(places.map((p) => p.sentence));
    if (old?.basis === result.basis && old.pdf === result.pdf && Array.isArray(old.places)) {
      result.places = [...result.places, ...old.places.filter((p) => !now.has(p.sentence))].slice(0, MAX_KEPT);
    }
    s.results[work.key] = result;
  });
  return result;
}

/** The text of a PDF of the project, which the interface has read before */
async function textOf(dir: string, path: string): Promise<string[]> {
  const pages = await storedText(dir, await pdfStat(dir, path));
  if (!pages) throw new HttpError(409, `${path} hasn't been read yet`);
  return pages;
}

/** What a source says about each place; null when there's no text of it to judge from. */
async function judge(work: CitedWork, places: Place[], text: string[] | null, signal?: AbortSignal): Promise<Omit<SourceResult, 'at' | 'pdf'> | null> {
  const pages = text && summary(text).chars >= MIN_TEXT ? text : null; // scanned: the abstract has to do
  const basis = pages ? 'pdf' : 'abstract';
  let abstract = typeof work.abstract === 'string' ? work.abstract.trim() : '';
  if (!abstract && !pages) abstract = (await referenceDetails({ doi: work.doi ?? undefined, title: work.title }))?.abstract ?? '';
  if (!pages && !abstract) return null;

  const { parts, partial } = pages ? partsFor(pages, places.map((p) => p.sentence)) : { parts: [] as SourcePart[] };
  const source = { title: work.title, authors: String(work.authors ?? ''), year: String(work.year ?? ''), abstract, parts };
  const checked = await checkSource(work.key, places, source, signal);

  // The AI's quote only counts when it is in the source; what's shown is the source's own text.
  const all = new SourceText(pages ?? [abstract]);
  const inAbstract = pages && abstract ? new SourceText([abstract]) : null;
  const results: PlaceResult[] = [];
  const lost: number[] = [];
  checked.forEach((c, i) => {
    const hit = c.quote ? (all.find(c.quote) ?? inAbstract?.find(c.quote) ?? null) : null;
    const inPdf = !!pages && !!hit && !!all.find(hit.text);
    results.push({ sentence: places[i].sentence, verdict: c.verdict, purpose: c.purpose, reason: c.reason, quote: hit?.text ?? '', page: inPdf ? hit!.page : null });
    if (!hit && c.verdict !== 'not-found') lost.push(i);
  });
  // A verdict without evidence isn't shown: the AI chooses from the source's own sentences instead.
  if (lost.length) {
    const lines = all.sentences();
    const again = await findEvidence(work.key, lost.map((i) => ({ sentence: places[i].sentence, first: checked[i] satisfies CheckedPlace, lines: linesFor(lines, `${places[i].sentence} ${checked[i].quote}`, 9000 / Math.min(lost.length, 4)) })), signal);
    again.forEach((a, n) => {
      const r = results[lost[n]];
      const line = a.line === null ? undefined : lines[a.line];
      Object.assign(r, { verdict: line ? a.verdict : 'not-found', reason: a.reason, quote: line?.text ?? '', page: line && pages ? line.page : null });
    });
  }
  return { basis, ...(partial && { partial }), places: results };
}

// --- Sentences without a citation ------------------------------------------------------------

const MAX_SENTENCES = 4000;
const MAX_FINE = 1000;

/** Finds the statements that need a source and have none. `sentences`: the whole text's, as sentencePlaces() gives them. */
export async function checkClaims(dir: string, body: { main?: unknown; sentences?: unknown } | undefined, signal?: AbortSignal) {
  const { main, sentences } = body ?? {};
  if (!str(main, 1000) || !main || main === '__proto__') throw new HttpError(400, 'main is required');
  if (!Array.isArray(sentences) || !sentences.length || sentences.length > MAX_SENTENCES || !sentences.every((s) => str(s, 20_000))) throw new HttpError(400, 'The sentences of the text are required');
  if (sentences.reduce((n: number, s: string) => n + s.length, 0) > 600_000) throw new HttpError(413, 'This document is too long to be read at once');
  const claims = { at: Date.now(), items: await findClaims(sentences, signal) };
  signal?.throwIfAborted();
  await change(dir, (s) => void (s.claims[main] = claims));
  return claims;
}

/** The user says a sentence needs no citation, or takes that back. */
export async function markFine(dir: string, sentence: unknown, fine: unknown) {
  if (!str(sentence, 20_000) || !sentence) throw new HttpError(400, 'sentence is required');
  await change(dir, (s) => {
    s.fine = [...s.fine.filter((x) => x !== sentence), ...(fine ? [sentence] : [])].slice(-MAX_FINE);
  });
}

// --- A better source -----------------------------------------------------------------------

/** A paper that may say what the sentence says. `key`: it's in the project's .bib already */
export type Candidate = Omit<FoundWork, 'doi'> & { doi: string | null; key: string | null };

export interface SuggestInput {
  /** The sentence; the citation to find a source for is `key` in it */
  place: Place;
  key: string;
  /** What's cited there now, and what was wrong with it */
  now?: { title: string; reason: string } | null;
  /** DOIs the sentence cites already */
  cited: string[];
  /** The project's other references */
  own: { key: string; title: string; authors: string; year: string; doi: string | null; abstract: string | null }[];
}

const MAX_OWN = 400;
const MAX_LISTED = 45;

/** Papers worth reading for a citation: from the project's own references and from the literature. Nothing is changed. */
export async function suggestSources(input: SuggestInput | undefined, signal?: AbortSignal): Promise<{ needs: string; candidates: Candidate[] }> {
  if (!input || !isPlace(input.place) || !str(input.key, 300) || !input.key) throw new HttpError(400, 'A sentence is required');
  const plan = await planSearch(input.key, input.place, input.now ?? null, signal);
  const queries = plan.queries.map((q) => q.replace(/\s+/g, ' ').trim().slice(0, 200)).filter(Boolean).slice(0, 4);
  const cited = new Set((Array.isArray(input.cited) ? input.cited : []).map((d) => String(d).toLowerCase()));
  const own = (Array.isArray(input.own) ? input.own : []).slice(0, MAX_OWN).filter((o) => str(o?.key, 300) && str(o.title, 2000));
  const words = searchWords(`${plan.needs} ${queries.join(' ')}`);
  const mine = own
    .map((o) => ({ o, score: relevance(`${o.title} ${o.abstract ?? ''}`, words) }))
    .filter((x) => x.score >= 2)
    .sort((a, b) => b.score - a.score)
    .slice(0, 12)
    .map(({ o }): Candidate => ({ title: o.title, authors: o.authors, year: o.year, venue: '', doi: o.doi, abstract: o.abstract ?? '', citedBy: 0, key: o.key }));
  const ownDoi = new Map(own.filter((o) => o.doi).map((o) => [o.doi!.toLowerCase(), o.key]));
  const found = queries.length ? await searchWorks(queries) : [];
  signal?.throwIfAborted();
  const listed = [...mine];
  for (const w of found) {
    const id = w.doi.toLowerCase();
    if (cited.has(id) || listed.some((c) => c.doi?.toLowerCase() === id)) continue;
    listed.push({ ...w, key: ownDoi.get(id) ?? null });
    if (listed.length >= MAX_LISTED) break;
  }
  if (!listed.length) return { needs: plan.needs, candidates: [] };
  const picks = await pickSources(input.key, input.place, plan.needs, listed, signal);
  return { needs: plan.needs, candidates: picks.map((n) => listed[n]) };
}

/** Whether a paper that isn't cited yet says what the sentence says. Its PDF: one of the project's, or the text of one read just now. */
export async function judgeSource(dir: string, input: { work: CitedWork; place: Place; pdf?: string | null; pages?: string[] | null } | undefined, signal?: AbortSignal) {
  if (!input?.work || !str(input.work.key, 300) || !str(input.work.title, 2000) || !isPlace(input.place)) throw new HttpError(400, 'A source and a sentence are required');
  const pages = input.pdf ? await textOf(dir, input.pdf) : isText(input.pages) ? input.pages : null;
  const r = await judge(input.work, [input.place], pages, signal);
  return r && { basis: r.basis, ...r.places[0] };
}

/** The source's sentences closest to a text, each with its neighbours, numbered by their place in `lines` */
function linesFor(lines: { text: string }[], about: string, max: number): Map<number, string> {
  const words = searchWords(about);
  const ranked = lines.map((l, i) => ({ i, score: relevance(l.text, words) })).sort((a, b) => b.score - a.score || a.i - b.i);
  const chosen = new Set<number>();
  let used = 0;
  for (const { i, score } of ranked) {
    if (used > max || !score) break;
    for (const k of [i - 1, i, i + 1]) {
      if (!lines[k] || chosen.has(k)) continue;
      chosen.add(k);
      used += lines[k].text.length;
    }
  }
  return new Map([...chosen].sort((a, b) => a - b).map((i) => [i, lines[i].text]));
}

