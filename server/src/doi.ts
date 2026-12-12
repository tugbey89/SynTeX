import { formatEntry, makeKey, normalizeDoi, parseBib } from '../../shared/bibtex.ts';
import { HttpError } from './paths.ts';

export interface DoiResult {
  doi: string;
  key: string;
  title: string;
  bibtex: string;
}

/**
 * DOI'yi doi.org üzerinden BibTeX olarak çeker (içerik pazarlığı; Crossref, DataCite vb.
 * kayıt kuruluşları yanıtlar), anahtarı ve biçimi düzenler.
 */
export async function fetchDoi(input: string, existingKeys: string[]): Promise<DoiResult> {
  const doi = normalizeDoi(input);
  if (!doi) throw new HttpError(400, 'Geçerli bir DOI değil (ör. 10.1103/PhysRev.47.777)');

  let res: Response;
  try {
    res = await fetch(`https://doi.org/${encodeURI(doi)}`, {
      headers: { Accept: 'application/x-bibtex; charset=utf-8', 'User-Agent': 'SynTeX/0.1' },
      redirect: 'follow',
      signal: AbortSignal.timeout(15000),
    });
  } catch (e) {
    throw new HttpError(502, `DOI servisine ulaşılamadı: ${(e as Error).message}`);
  }
  if (res.status === 404) throw new HttpError(404, `DOI bulunamadı: ${doi}`);
  if (!res.ok) throw new HttpError(502, `DOI servisi hata döndürdü (HTTP ${res.status})`);

  const text = await res.text();
  const [entry] = parseBib(text);
  if (!entry) throw new HttpError(502, 'DOI servisinden BibTeX alınamadı');

  const f = entry.fields;
  if (f.pages) f.pages.value = f.pages.value.replace(/\s*[–—-]+\s*/g, '--');
  if (f.month) f.month = { value: f.month.value.toLowerCase().slice(0, 3), bare: true };
  // doi alanı varken dx.doi.org bağlantısı gereksiz tekrar
  if (f.url && /doi\.org\//i.test(f.url.value)) delete f.url;
  f.doi = { value: doi, bare: false };
  entry.key = makeKey(f, existingKeys);

  return { doi, key: entry.key, title: f.title?.value ?? '', bibtex: formatEntry(entry) };
}
