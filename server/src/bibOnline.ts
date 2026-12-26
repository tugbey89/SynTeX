/**
 * Compares a reference with what its publisher registered: retractions, a preprint that has been
 * published since, and a wrong year, volume, page, title or author. Only the DOI, the arXiv number
 * or the title is sent. No AI.
 */
import { asciiFold, normalizeDoi } from '../../shared/bibtex.ts';
import { arxivApi, arxivId } from './literature.ts';
import { HttpError } from './paths.ts';
import { getJson as fetchJson, plainTitle, sameTitle as sameWords } from './references.ts';

/** A reference as the .bib file has it */
export interface BibWork {
  type: string;
  doi: string;
  eprint: string;
  title: string;
  author: string;
  year: string;
  journal: string;
  volume: string;
  pages: string;
}

export interface OnlineIssue {
  kind: 'retracted' | 'notice' | 'published' | 'differs' | 'doi';
  message: string;
  /** Values that would put it right */
  fields?: Record<string, string>;
  /** The published version's DOI, to take the whole entry from */
  replaceWith?: string;
  /** A page about it */
  url?: string;
}

export interface OnlineResult {
  /** Whether it was found at all */
  found: boolean;
  issues: OnlineIssue[];
}

type Dated = { 'date-parts'?: (number | null)[][] } | null;
interface Registered {
  DOI?: string;
  type?: string;
  title?: string[];
  subtitle?: string[];
  author?: { family?: string; name?: string }[];
  volume?: string;
  page?: string;
  'article-number'?: string;
  published?: Dated;
  'published-print'?: Dated;
  'published-online'?: Dated;
  issued?: Dated;
  'container-title'?: string[];
  'short-container-title'?: string[];
  'updated-by'?: { DOI?: string; type?: string }[];
  relation?: Record<string, { id?: string; 'id-type'?: string }[]>;
}

/** Crossref turns away requests that come too fast: those wait and try again. */
async function getJson(url: string): Promise<unknown> {
  for (let wait = 1500; ; wait *= 2) {
    try {
      return await fetchJson(url);
    } catch (e) {
      if (!/HTTP 429/.test((e as Error).message) || wait > 6000) throw e;
      await new Promise((r) => setTimeout(r, wait * (1 + Math.random())));
    }
  }
}

const simple = (s: string) => asciiFold(plainTitle(s)).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const link = (doi: string) => `https://doi.org/${encodeURI(doi)}`;
const noTags = (s: string) => s.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();

/** Letters and digits only: "C$_{\\mathrm{3}}$N$_4$", "{{C}}3{{N}}4" and "C3N4" are the same */
const bare = (s: string) => asciiFold(s.replace(/\\(?:math[a-z]+|text[a-z]*|ce|rm|it|bf)\b\s*/g, '')).toLowerCase().replace(/[^a-z0-9]+/g, '');
/** The same title, though formulas in it may be split into words in another way */
export function sameTitle(a: string, b: string): boolean {
  if (sameWords(a, b)) return true;
  const [x, y] = [bare(a), bare(b)];
  if (!x || !y) return false;
  if (x.includes(y) || y.includes(x)) return Math.min(x.length, y.length) > 15;
  const long = (s: string) => new Set(simple(s).split(' ').filter((w) => /^[a-z]{4,}$/.test(w)));
  const [p, q] = [long(a), long(b)];
  const common = [...p].filter((w) => q.has(w)).length;
  return common >= 3 && common / Math.max(p.size, q.size) >= 0.75;
}

/** The first author's surname, whichever way it is written */
function surname(author: string): string {
  const first = author.split(/\s+and\s+/i)[0].trim();
  return simple(first.includes(',') ? first.split(',')[0] : (first.split(/[\s~]+/).at(-1) ?? ''));
}
function sameAuthor(author: string, r: Registered): boolean {
  const mine = surname(author).replace(/ /g, '');
  const theirs = simple(r.author?.[0]?.family ?? r.author?.[0]?.name ?? '').replace(/ /g, '');
  return !mine || !theirs || theirs.includes(mine) || mine.includes(theirs);
}

/** "Phys. Rev. B" is "Physical Review B": every word starts one of the full name's, in order. */
export function sameJournal(have: string, names: string[]): boolean {
  const skip = /^(?:the|of|and|for|in|on|a|part|section)$/;
  const words = (s: string) => simple(s).split(' ').filter((w) => w && !skip.test(w));
  const mine = words(have);
  return names.some((n) => {
    const full = words(n);
    if (!mine.length || mine.join('') === full.map((w) => w[0]).join('') || mine.join('') === full.join('')) return true;
    let at = 0;
    return mine.every((w) => {
      while (at < full.length && !(full[at].startsWith(w) || w.startsWith(full[at]) || (w[0] === full[at][0] && w.length > 2 && isSubsequence(w, full[at])))) at++;
      return at++ < full.length;
    });
  });
}
function isSubsequence(short: string, long: string): boolean {
  let i = 0;
  for (const c of long) if (c === short[i]) i++;
  return i === short.length;
}

const yearsOf = (r: Registered) =>
  [...new Set([r['published-print'], r.published, r.issued, r['published-online']].map((d) => d?.['date-parts']?.[0]?.[0]).filter((y): y is number => !!y))].map(String);
const firstPage = (s: string) => /[A-Za-z]*\d+/.exec(s.replace(/\s+/g, ''))?.[0].toLowerCase().replace(/^([a-z]*)0+(?=\d)/, '$1') ?? '';

/** What differs between the entry and the registered data */
export function compare(e: BibWork, r: Registered): OnlineIssue[] {
  const out: OnlineIssue[] = [];
  const title = noTags(r.title?.[0] ?? '').replace(/^(?:RETRACTED|WITHDRAWN)(?: ARTICLE)?:\s*/i, '');
  const withSubtitle = `${title} ${noTags(r.subtitle?.[0] ?? '')}`.trim();
  const url = r.DOI ? link(r.DOI) : undefined;
  if (e.title && title && !sameTitle(e.title, title) && !sameTitle(e.title, withSubtitle)) {
    // The rest would only repeat that it's another paper
    return [{ kind: 'doi', message: `Its DOI belongs to another paper: “${title}”.`, url }];
  }
  if (!sameAuthor(e.author, r)) out.push({ kind: 'differs', message: `The first author is ${r.author![0].family ?? r.author![0].name}.`, url });
  const years = yearsOf(r);
  const year = /\d{4}/.exec(e.year)?.[0];
  if (year && years.length && !years.includes(year)) out.push({ kind: 'differs', message: `The year is ${years[0]}, not ${year}.`, fields: { year: years[0] }, url });
  if (e.volume && r.volume && simple(e.volume) !== simple(r.volume)) out.push({ kind: 'differs', message: `The volume is ${r.volume}, not ${e.volume}.`, fields: { volume: r.volume }, url });
  const pages = [r['article-number'], r.page].filter((x): x is string => !!x);
  if (e.pages && pages.length && !pages.some((p) => firstPage(p) === firstPage(e.pages))) {
    const right = (r.page ?? r['article-number'])!.replace(/\s*[-–—]+\s*/g, '--');
    out.push({ kind: 'differs', message: `The pages are ${right.replace('--', '–')}, not ${e.pages.replace(/-+/, '–')}.`, fields: { pages: right }, url });
  }
  const journals = [...(r['container-title'] ?? []), ...(r['short-container-title'] ?? [])].map(noTags);
  if (e.type === 'article' && e.journal && journals.length && !/arxiv|preprint/i.test(e.journal) && !e.journal.startsWith('\\') && !sameJournal(e.journal, journals)) {
    out.push({ kind: 'differs', message: `The journal is ${journals[0]}, not ${plainTitle(e.journal)}.`, fields: { journal: journals[0].replace(/(?<!\\)&/g, '\\&') }, url });
  }
  return out;
}

const NOTICES: Record<string, string> = {
  retraction: 'This paper has been retracted.',
  withdrawal: 'This paper has been withdrawn.',
  removal: 'This paper has been removed by its publisher.',
  expression_of_concern: 'The journal has published an expression of concern about it.',
};

function notices(r: Registered): OnlineIssue[] {
  const out: OnlineIssue[] = [];
  for (const u of r['updated-by'] ?? []) {
    const type = (u.type ?? '').toLowerCase().replace(/[ -]/g, '_');
    const message = NOTICES[type];
    if (message && !out.some((o) => o.message === message)) out.push({ kind: type === 'expression_of_concern' ? 'notice' : 'retracted', message, url: u.DOI ? link(u.DOI) : undefined });
  }
  if (!out.length && /^(?:RETRACTED|WITHDRAWN)\b/.test(r.title?.[0] ?? '')) out.push({ kind: 'retracted', message: NOTICES.retraction, url: r.DOI && link(r.DOI) });
  return out;
}

const missing = (e: unknown) => /HTTP 404/.test((e as Error).message);
const registered = async (doi: string) => ((await getJson(`https://api.crossref.org/works/${encodeURIComponent(doi)}`)) as { message?: Registered }).message ?? null;

const PUBLISHED = /^(?:journal-article|proceedings-article|book-chapter)$/;
/** The published paper with this title and first author */
async function byTitle(e: BibWork): Promise<Registered | null> {
  if (simple(e.title).split(' ').length < 4) return null; // too short to be sure
  const q = new URLSearchParams({ 'query.bibliographic': `${plainTitle(e.title)} ${surname(e.author)}`.trim(), rows: '5' });
  const items = ((await getJson(`https://api.crossref.org/works?${q}`)) as { message?: { items?: Registered[] } }).message?.items ?? [];
  return items.find((r) => PUBLISHED.test(r.type ?? '') && !!r.DOI && sameTitle(noTags(r.title?.[0] ?? ''), e.title) && !!r.author?.length && sameAuthor(e.author, r)) ?? null;
}

const inJournal = (r: Registered) => {
  const years = yearsOf(r);
  return [noTags(r['container-title']?.[0] ?? 'a journal'), r.volume && `vol. ${r.volume}`, years[0] && `(${years[0]})`].filter(Boolean).join(' ');
};

export async function checkOnline(e: BibWork): Promise<OnlineResult> {
  const doi = normalizeDoi(e.doi);
  const arxiv = arxivId(doi?.replace(/^10\.48550\//i, '')) ?? arxivId(e.eprint) ?? arxivId(/arxiv[:\s]*(\S+)/i.exec(e.journal)?.[1]);
  const isPreprint = (!doi || /^10\.48550\//i.test(doi)) && !!arxiv && (!e.journal || /arxiv|preprint/i.test(e.journal));
  try {
    if (isPreprint) {
      const known = normalizeDoi(/<arxiv:doi[^>]*>\s*([^<]+?)\s*</.exec(await arxivApi(`id_list=${encodeURIComponent(arxiv)}`))?.[1] ?? '');
      let r: Registered | null = null;
      if (known) r = await registered(known).catch(() => null);
      r ??= await byTitle(e);
      if (!r?.DOI) return { found: true, issues: [] };
      return { found: true, issues: [...notices(r), { kind: 'published', message: `Published since, in ${inJournal(r)}.`, replaceWith: r.DOI, url: link(r.DOI) }] };
    }
    if (doi) {
      let r: Registered | null;
      try {
        r = await registered(doi);
      } catch (err) {
        if (!missing(err)) throw err;
        // Registered elsewhere (a data set, a thesis), or mistyped
        const res = await fetch(`https://doi.org/api/handles/${encodeURI(doi)}`, { headers: { 'User-Agent': 'SynTeX/0.1' }, signal: AbortSignal.timeout(12000) });
        await res.body?.cancel().catch(() => {});
        return res.status === 404 ? { found: false, issues: [{ kind: 'doi', message: `This DOI doesn’t exist: ${doi}.` }] } : { found: res.ok, issues: [] };
      }
      if (!r) return { found: false, issues: [] };
      const out = [...notices(r), ...compare(e, r)];
      const journal = r.type === 'posted-content' ? normalizeDoi(r.relation?.['is-preprint-of']?.find((x) => x['id-type'] === 'doi')?.id ?? '') : null;
      const paper = journal ? await registered(journal).catch(() => null) : null;
      if (paper?.DOI) out.push({ kind: 'published', message: `Published since, in ${inJournal(paper)}.`, replaceWith: paper.DOI, url: link(paper.DOI) });
      return { found: true, issues: out };
    }
    const r = e.title && !/^(?:book|phdthesis|mastersthesis|thesis|online|software)$/.test(e.type) ? await byTitle(e) : null;
    if (!r) return { found: false, issues: [] };
    return { found: true, issues: [...notices(r), ...compare(e, r), { kind: 'doi', message: `It has no DOI; its DOI is ${r.DOI}.`, fields: { doi: r.DOI! }, url: link(r.DOI!) }] };
  } catch (err) {
    throw err instanceof HttpError ? err : new HttpError(502, `Couldn't look it up: ${(err as Error).message}`);
  }
}
