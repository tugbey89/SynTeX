import { formatEntry, makeKey, normalizeDoi, parseBib } from '../../shared/bibtex.ts';
import { HttpError } from './paths.ts';

export interface DoiResult {
  doi: string;
  key: string;
  title: string;
  bibtex: string;
}

/**
 * Fetches a DOI as BibTeX through doi.org (content negotiation; registration agencies such as
 * Crossref and DataCite respond) and tidies the key and formatting.
 */
export async function fetchDoi(input: string, existingKeys: string[]): Promise<DoiResult> {
  const doi = normalizeDoi(input);
  if (!doi) throw new HttpError(400, 'Not a valid DOI (e.g. 10.1103/PhysRev.47.777)');

  let res: Response;
  const encoded = doi.split('/').map(encodeURIComponent).join('/');
  try {
    res = await fetch(`https://doi.org/${encoded}`, {
      headers: { Accept: 'application/x-bibtex; charset=utf-8', 'User-Agent': 'SynTeX/0.1' },
      redirect: 'follow',
      signal: AbortSignal.timeout(15000),
    });
  } catch (e) {
    throw new HttpError(502, `Couldn't reach the DOI service: ${(e as Error).message}`);
  }
  if (res.status === 404) throw new HttpError(404, `DOI not found: ${doi}`);
  if (!res.ok) throw new HttpError(502, `The DOI service returned an error (HTTP ${res.status})`);

  const text = await res.text();
  const [entry] = parseBib(text);
  if (!entry) throw new HttpError(502, 'Couldn\'t get BibTeX from the DOI service');

  const f = entry.fields;
  if (f.pages) f.pages.value = f.pages.value.replace(/\s*[–—-]+\s*/g, '--');
  if (f.month) f.month = { value: f.month.value.toLowerCase().slice(0, 3), bare: true };
  // with a doi field, a dx.doi.org url is redundant
  if (f.url && /doi\.org\//i.test(f.url.value)) delete f.url;
  f.doi = { value: doi, bare: false };
  entry.key = makeKey(f, existingKeys);

  return { doi, key: entry.key, title: f.title?.value ?? '', bibtex: formatEntry(entry) };
}
