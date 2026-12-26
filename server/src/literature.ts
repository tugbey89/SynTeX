/**
 * Looking papers up on the internet: a free, legal PDF of a cited paper (arXiv, or a copy that
 * OpenAlex lists as open access), and papers on a subject. Only identifiers, titles and search
 * words are sent, never the manuscript's text.
 */
import { isIP } from 'node:net';
import { normalizeDoi } from '../../shared/bibtex.ts';
import { HttpError } from './paths.ts';
import { fromInvertedIndex, getJson, plainTitle, sameTitle } from './references.ts';

const MAX_PDF = 60 * 1024 * 1024;
const MAX_HOPS = 8;

/** "arXiv:1901.01964v2", an arXiv DOI or address → 1901.01964 */
export function arxivId(s: string | null | undefined): string | null {
  const m = /(?:^|arxiv[.:/\s]*|arxiv\.org\/(?:abs|pdf|html)\/)(\d{4}\.\d{4,5}|[a-z-]+(?:\.[A-Z]{2})?\/\d{7})(?:v\d+)?(?:\.pdf)?$/i.exec((s ?? '').trim());
  return m ? m[1] : null;
}

interface Location {
  pdf_url?: string | null;
  landing_page_url?: string | null;
  is_oa?: boolean;
  source?: { display_name?: string | null } | null;
}
interface OaWork {
  id?: string;
  doi?: string | null;
  title?: string | null;
  publication_year?: number | null;
  type?: string | null;
  cited_by_count?: number;
  authorships?: { author?: { display_name?: string } }[];
  abstract_inverted_index?: Record<string, number[]> | null;
  primary_location?: Location | null;
  locations?: Location[] | null;
}

// --- arXiv ----------------------------------------------------------------------------

/** arXiv asks for three seconds between requests */
const ARXIV_GAP = 3000;
let arxivTurn: Promise<unknown> = Promise.resolve();
export function arxivApi(query: string): Promise<string> {
  const mine = arxivTurn.then(async () => {
    const res = await fetch(`https://export.arxiv.org/api/query?${query}`, { headers: { 'User-Agent': 'SynTeX/0.1' }, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.text();
  });
  arxivTurn = mine.catch(() => {}).then(() => new Promise((r) => setTimeout(r, ARXIV_GAP)));
  return mine;
}

/** The id and title of each paper in arXiv's answer */
export function arxivEntries(xml: string): { id: string; title: string }[] {
  return [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].flatMap(([, e]) => {
    const id = arxivId(/<id>\s*([^<]+?)\s*<\/id>/.exec(e)?.[1]);
    const title = (/<title[^>]*>([\s\S]*?)<\/title>/.exec(e)?.[1] ?? '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
    return id ? [{ id, title }] : [];
  });
}

async function arxivByTitle(title: string): Promise<string | null> {
  const words = [...new Set(plainTitle(title).match(/[A-Za-z]{4,}/g) ?? [])].sort((a, b) => b.length - a.length).slice(0, 7);
  if (words.length < 3) return null;
  const q = new URLSearchParams({ search_query: words.map((w) => `ti:${w}`).join(' AND '), max_results: '5' });
  return arxivEntries(await arxivApi(q.toString())).find((e) => sameTitle(e.title, title))?.id ?? null;
}

// --- A free PDF ------------------------------------------------------------------------

/** Addresses come from the internet: only ordinary public web addresses are fetched. */
export function isPublicUrl(url: string): boolean {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^\[|\]$/g, '');
    return (u.protocol === 'https:' || u.protocol === 'http:') && !u.username && !u.port && !isIP(host) && host.includes('.') && !/\.(?:localhost|local|internal|lan|home|test)\.?$/i.test(host);
  } catch {
    return false;
  }
}

/** The PDF at an address, or null when there's something else there (a web page, a login). */
async function fetchPdf(url: string, signal?: AbortSignal): Promise<Buffer | null> {
  const limit = AbortSignal.any([AbortSignal.timeout(60_000), ...(signal ? [signal] : [])]);
  for (let hop = 0; hop < MAX_HOPS; hop++) {
    if (!isPublicUrl(url)) return null;
    const res = await fetch(url, { redirect: 'manual', headers: { Accept: 'application/pdf,*/*;q=0.8', 'User-Agent': 'SynTeX/0.1' }, signal: limit });
    const next = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
    if (next) {
      await res.body?.cancel().catch(() => {});
      url = new URL(next, url).href;
      continue;
    }
    if (!res.ok || !res.body) {
      await res.body?.cancel().catch(() => {});
      return null;
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of res.body) {
      chunks.push(chunk);
      size += chunk.length;
      const head = Buffer.concat(chunks.slice(0, 4)).subarray(0, 1024);
      if (size > MAX_PDF || (head.length >= 1024 && !head.includes('%PDF-'))) return null; // leaving the loop ends the download
    }
    const data = Buffer.concat(chunks);
    return data.subarray(0, 1024).includes('%PDF-') ? data : null;
  }
  return null;
}

export interface WorkId {
  doi?: string | null;
  eprint?: string | null;
  title?: string;
}

const pdfAddress = (id: string) => `https://arxiv.org/pdf/${id}`;

/** Where free copies of a work are said to be, the likeliest first; each step is only taken when it's needed. */
async function* addresses(work: WorkId): AsyncGenerator<string> {
  const doi = work.doi ? normalizeDoi(work.doi) : null;
  const known = arxivId(work.eprint) ?? arxivId(doi?.replace(/^10\.48550\//i, ''));
  if (known) yield pdfAddress(known);
  let found: OaWork | null = null;
  if (doi) found = (await getJson(`https://api.openalex.org/works/doi:${encodeURIComponent(doi)}?select=id,locations`).catch(() => null)) as OaWork | null;
  const locations = found?.locations ?? [];
  for (const l of locations) {
    const id = arxivId(l.landing_page_url) ?? arxivId(l.pdf_url);
    if (id && id !== known) yield pdfAddress(id);
  }
  for (const l of locations) if (l.is_oa && l.pdf_url && !/arxiv\.org/i.test(l.pdf_url)) yield l.pdf_url;
  if (!known && work.title) {
    const id = await arxivByTitle(work.title).catch(() => null);
    if (id) yield pdfAddress(id);
  }
}

/** A free PDF of the work. `skip`: addresses whose PDF turned out to be something else. */
export async function openPdf(work: WorkId, skip: string[] = [], signal?: AbortSignal): Promise<{ data: Buffer; url: string }> {
  if (!work.doi && !work.eprint && !work.title) throw new HttpError(400, 'A DOI, an arXiv number or a title is required');
  const tried = new Set(skip);
  for await (const url of addresses(work)) {
    signal?.throwIfAborted();
    if (tried.has(url)) continue;
    tried.add(url);
    const data = await fetchPdf(url, signal).catch(() => null);
    if (data) return { data, url };
  }
  signal?.throwIfAborted();
  throw new HttpError(404, 'No free copy was found. If you have access to it, download it from the publisher and add it.');
}

// --- Papers on a subject -----------------------------------------------------------------

export interface FoundWork {
  title: string;
  /** "Sheng Li, Qiye Zheng, …" */
  authors: string;
  year: string;
  venue: string;
  doi: string;
  abstract: string;
  citedBy: number;
}

const FOUND_FIELDS = 'id,doi,title,authorships,publication_year,type,cited_by_count,abstract_inverted_index,primary_location';
const noTags = (s: string) => s.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

async function searchOpenAlex(query: string): Promise<FoundWork[]> {
  const q = new URLSearchParams({ search: query, 'per-page': '12', select: FOUND_FIELDS });
  const r = (await getJson(`https://api.openalex.org/works?${q}`)) as { results?: OaWork[] };
  return (r.results ?? []).flatMap((w) => {
    const doi = w.doi ? normalizeDoi(w.doi) : null;
    if (!doi || !w.title || /^(?:paratext|peer-review|dataset|supplementary-materials|erratum|retraction)$/.test(w.type ?? '')) return [];
    const names = (w.authorships ?? []).map((a) => a.author?.display_name ?? '').filter(Boolean);
    return [{
      title: noTags(w.title),
      authors: names.length > 4 ? `${names.slice(0, 3).join(', ')}, …` : names.join(', '),
      year: String(w.publication_year ?? ''),
      venue: w.primary_location?.source?.display_name ?? '',
      doi,
      abstract: w.abstract_inverted_index ? noTags(fromInvertedIndex(w.abstract_inverted_index)) : '',
      citedBy: w.cited_by_count ?? 0,
    }];
  });
}

interface CrossrefItem {
  DOI?: string;
  title?: string[];
  author?: { given?: string; family?: string }[];
  published?: { 'date-parts'?: number[][] };
  'container-title'?: string[];
  abstract?: string;
  'is-referenced-by-count'?: number;
}

async function searchCrossref(query: string): Promise<FoundWork[]> {
  const q = new URLSearchParams({ 'query.bibliographic': query, rows: '12', filter: 'type:journal-article', select: 'DOI,title,author,published,container-title,abstract,is-referenced-by-count' });
  const r = (await getJson(`https://api.crossref.org/works?${q}`)) as { message?: { items?: CrossrefItem[] } };
  return (r.message?.items ?? []).flatMap((w) => {
    const doi = w.DOI ? normalizeDoi(w.DOI) : null;
    if (!doi || !w.title?.[0]) return [];
    const names = (w.author ?? []).map((a) => [a.given, a.family].filter(Boolean).join(' ')).filter(Boolean);
    return [{
      title: noTags(w.title[0]),
      authors: names.length > 4 ? `${names.slice(0, 3).join(', ')}, …` : names.join(', '),
      year: String(w.published?.['date-parts']?.[0]?.[0] ?? ''),
      venue: w['container-title']?.[0] ?? '',
      doi,
      abstract: noTags(w.abstract ?? ''),
      citedBy: w['is-referenced-by-count'] ?? 0,
    }];
  });
}

/** Papers found with any of the queries, each once; every query's first results come first. */
export async function searchWorks(queries: string[]): Promise<FoundWork[]> {
  let problem: unknown;
  const lists = await Promise.all(
    queries.map((q) =>
      // OpenAlex has the abstracts, but a daily limit
      searchOpenAlex(q)
        .catch(() => searchCrossref(q))
        .catch((e) => {
          problem = e;
          return [] as FoundWork[];
        }),
    ),
  );
  if (problem && lists.every((l) => !l.length)) throw new HttpError(502, `Couldn't search for papers: ${(problem as Error).message}`);
  const out = new Map<string, FoundWork>();
  for (let i = 0; i < Math.max(0, ...lists.map((l) => l.length)); i++) {
    for (const l of lists) if (l[i] && !out.has(l[i].doi.toLowerCase())) out.set(l[i].doi.toLowerCase(), l[i]);
  }
  return [...out.values()];
}
