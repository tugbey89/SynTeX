import { normalizeDoi } from '../../shared/bibtex.ts';
import { getOpenAlexKey } from './ai/client.ts';
import { HttpError } from './paths.ts';

/** What the citation popup shows beyond the .bib entry: found by DOI, or else by title. */
export interface RefDetails {
  doi: string | null;
  abstract: string | null;
  citedBy: number | null;
  /** Link to the works citing this one */
  citedByUrl: string | null;
  /** An open-access PDF, when there is one */
  pdfUrl: string | null;
  /** The publisher's page */
  landingUrl: string | null;
  source: 'openalex' | 'crossref' | null;
}

const EMPTY: RefDetails = {
  doi: null, abstract: null, citedBy: null, citedByUrl: null, pdfUrl: null, landingUrl: null, source: null,
};

const TTL = 24 * 3600_000;
const FAIL_TTL = 5 * 60_000;
const MAX_CACHED = 1000;
const cache = new Map<string, { at: number; ttl: number; value: Promise<RefDetails> }>();

export function referenceDetails(input: { doi?: string; title?: string }): Promise<RefDetails> {
  const doi = input.doi ? normalizeDoi(input.doi) : null;
  const title = (input.title ?? '').trim();
  if (!doi && title.length < 8) return Promise.resolve(EMPTY);
  const id = doi ? `doi:${doi.toLowerCase()}` : `title:${normTitle(title)}`;
  const hit = cache.get(id);
  if (hit && Date.now() - hit.at < hit.ttl) return hit.value;
  const value = lookup(doi, title);
  const entry = { at: Date.now(), ttl: TTL, value };
  cache.delete(id);
  cache.set(id, entry);
  if (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value!); // the oldest
  value.then((r) => {
    if (!r.source) entry.ttl = FAIL_TTL;
  }, () => {
    if (cache.get(id) === entry) cache.delete(id);
  });
  return value;
}

async function lookup(doi: string | null, title: string): Promise<RefDetails> {
  const fromOpenAlex = await openAlex(doi, title).catch(() => null);
  if (fromOpenAlex?.abstract) return fromOpenAlex;
  // OpenAlex has no abstract for many publishers' papers; Crossref sometimes does.
  const fromCrossref = await crossref(fromOpenAlex?.doi ?? doi, title).catch(() => null);
  if (fromOpenAlex && fromCrossref) {
    return { ...fromOpenAlex, abstract: fromCrossref.abstract, doi: fromOpenAlex.doi ?? fromCrossref.doi };
  }
  return fromOpenAlex ?? fromCrossref ?? EMPTY;
}

const OPENALEX = 'https://api.openalex.org/';
const get = (url: string) => fetch(url, { headers: { Accept: 'application/json', 'User-Agent': 'SynTeX/0.1' }, signal: AbortSignal.timeout(12000) });
const withKey = (url: string, key: string) => `${url}${url.includes('?') ? '&' : '?'}api_key=${encodeURIComponent(key)}`;

/** Asks OpenAlex whether a key works, before it's saved. Returns it without spaces picked up when copying. */
export async function checkOpenAlexKey(typed: string): Promise<string> {
  const key = typed.replace(/\s+/g, '');
  if (!/^[\x21-\x7e]{8,200}$/.test(key)) throw new HttpError(400, "This doesn't look like an OpenAlex API key.");
  // Offline: saved without the check
  const res = await get(withKey(`${OPENALEX}rate-limit`, key)).catch(() => null);
  await res?.body?.cancel().catch(() => {});
  if (res?.status === 401 || res?.status === 403) throw new HttpError(400, "OpenAlex didn't accept this key.");
  return key;
}

export async function getJson(url: string): Promise<unknown> {
  // Without a key OpenAlex has a small daily limit, shared by everyone on the network
  const key = url.startsWith(OPENALEX) ? (await getOpenAlexKey())?.key : undefined;
  let res = await get(key ? withKey(url, key) : url);
  // A key that was deleted at OpenAlex: it still answers without one
  if (key && res.status === 401) {
    await res.body?.cancel().catch(() => {});
    res = await get(url);
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

interface OpenAlexWork {
  id?: string;
  doi?: string | null;
  title?: string | null;
  cited_by_count?: number;
  abstract_inverted_index?: Record<string, number[]> | null;
  best_oa_location?: { pdf_url?: string | null; landing_page_url?: string | null } | null;
  primary_location?: { landing_page_url?: string | null } | null;
}

const OA_FIELDS = 'id,doi,title,cited_by_count,abstract_inverted_index,best_oa_location,primary_location';

async function openAlex(doi: string | null, title: string): Promise<RefDetails | null> {
  let work: OpenAlexWork | null = null;
  if (doi) {
    work = (await getJson(`https://api.openalex.org/works/doi:${encodeURIComponent(doi)}?select=${OA_FIELDS}`)) as OpenAlexWork;
  } else {
    const q = new URLSearchParams({ search: plainTitle(title), 'per-page': '3', select: OA_FIELDS });
    const r = (await getJson(`https://api.openalex.org/works?${q}`)) as { results?: OpenAlexWork[] };
    work = r.results?.find((w) => sameTitle(w.title ?? '', title)) ?? null;
  }
  if (!work?.id) return null;
  const shortId = work.id.replace(/^https?:\/\/openalex\.org\//, '');
  return {
    doi: work.doi ? normalizeDoi(work.doi) : doi,
    abstract: work.abstract_inverted_index ? fromInvertedIndex(work.abstract_inverted_index) : null,
    citedBy: work.cited_by_count ?? null,
    citedByUrl: work.cited_by_count ? `https://openalex.org/works?filter=cites:${shortId}` : null,
    pdfUrl: work.best_oa_location?.pdf_url ?? null,
    landingUrl: work.primary_location?.landing_page_url ?? work.best_oa_location?.landing_page_url ?? null,
    source: 'openalex',
  };
}

interface CrossrefWork {
  DOI?: string;
  title?: string[];
  abstract?: string;
  'is-referenced-by-count'?: number;
  URL?: string;
}

async function crossref(doi: string | null, title: string): Promise<RefDetails | null> {
  let work: CrossrefWork | null = null;
  if (doi) {
    work = ((await getJson(`https://api.crossref.org/works/${encodeURIComponent(doi)}`)) as { message?: CrossrefWork }).message ?? null;
  } else {
    const q = new URLSearchParams({
      'query.bibliographic': plainTitle(title),
      rows: '3',
      select: 'DOI,title,abstract,is-referenced-by-count,URL',
    });
    const r = (await getJson(`https://api.crossref.org/works?${q}`)) as { message?: { items?: CrossrefWork[] } };
    work = r.message?.items?.find((w) => sameTitle(w.title?.[0] ?? '', title)) ?? null;
  }
  if (!work?.DOI) return null;
  return {
    doi: normalizeDoi(work.DOI),
    abstract: work.abstract ? fromJats(work.abstract) : null,
    citedBy: work['is-referenced-by-count'] ?? null,
    citedByUrl: null,
    pdfUrl: null,
    landingUrl: work.URL ?? null,
    source: 'crossref',
  };
}

export function fromInvertedIndex(index: Record<string, number[]>): string {
  const words: string[] = [];
  for (const [word, positions] of Object.entries(index)) for (const p of positions) words[p] = word;
  return tidy(words.filter((w) => w !== undefined).join(' '));
}

/** Crossref abstracts are JATS XML; a leading <jats:title> is a heading or an editor's teaser, not the abstract. */
export function fromJats(xml: string): string {
  return tidy(
    xml
      .replace(/<jats:title>[\s\S]*?<\/jats:title>/g, ' ')
      .replace(/<\/jats:p>/g, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&amp;/g, '&'),
  ).replace(/^(Abstract|ABSTRACT)\s*/, '');
}

function tidy(s: string): string {
  return s.replace(/[ \t\r]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();
}

/** A .bib title without TeX markup, for searching. */
export function plainTitle(t: string): string {
  return t.replace(/\\[a-zA-Z]+\s*/g, (m) => m.slice(1)).replace(/[{}$\\]/g, '').replace(/\s+/g, ' ').trim();
}

function normTitle(t: string): string {
  return plainTitle(t).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

/** Search results are only trusted when the titles agree (word overlap), so a wrong paper isn't shown. */
export function sameTitle(a: string, b: string): boolean {
  const wa = new Set(normTitle(a).split(' ').filter(Boolean));
  const wb = new Set(normTitle(b).split(' ').filter(Boolean));
  if (!wa.size || !wb.size) return false;
  let common = 0;
  for (const w of wa) if (wb.has(w)) common++;
  return common / Math.max(wa.size, wb.size) >= 0.8;
}
