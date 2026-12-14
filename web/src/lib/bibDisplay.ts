import type { BibEntry } from '../../../shared/bibtex.ts';

/** A .bib entry as the citation popup shows it. */
export interface CiteEntry {
  key: string;
  /** The .bib file it is in */
  file: string;
  title: string;
  /** "S Li, Z Qin, H Wu…" */
  authors: string;
  venue: string;
  year: string;
  doi: string | null;
  url: string | null;
  abstract: string | null;
}

const ACCENTS: Record<string, string> = {
  '"': '̈', "'": '́', '`': '̀', '^': '̂', '~': '̃', '=': '̄', '.': '̇',
  c: '̧', u: '̆', v: '̌', H: '̋', k: '̨', r: '̊',
};
const LETTERS: Record<string, string> = { i: 'ı', j: 'ȷ', ss: 'ß', o: 'ø', O: 'Ø', aa: 'å', AA: 'Å', ae: 'æ', AE: 'Æ', oe: 'œ', OE: 'Œ', l: 'ł', L: 'Ł' };
const KEEP = new Set(['TeX', 'LaTeX', 'BibTeX', 'LaTeXe']);

/** BibTeX text without TeX markup: {\"o} → ö, {\TeX} → TeX, $\mathrm{C_3N_4}$ → C3N4, -- → –. */
export function texToPlain(s: string): string {
  return s
    .replace(/\$([^$]*)\$/g, (_, m: string) => m.replace(/\\[a-zA-Z]+\s*/g, '').replace(/[_^]/g, ''))
    .replace(/\\(["'`^~=.])\s*\{?\\?([a-zA-Z])\}?/g, (_, a: string, c: string) => (c === 'i' ? 'i' : c) + ACCENTS[a])
    .replace(/\\([cuvHkr])\s*\{\\?([a-zA-Z])\}/g, (_, a: string, c: string) => c + ACCENTS[a])
    .replace(/\\([cuvHkr])\s+([a-zA-Z])/g, (_, a: string, c: string) => c + ACCENTS[a])
    .replace(/\\(ss|aa|AA|ae|AE|oe|OE|[ijoOlL])(?![a-zA-Z])\s*/g, (_, c: string) => LETTERS[c])
    .replace(/\\([&%$#_{}])/g, '$1')
    .replace(/\\([a-zA-Z]+)\s*/g, (_, cmd: string) => (KEEP.has(cmd) ? cmd : ''))
    .replace(/---/g, '—')
    .replace(/--/g, '–')
    .replace(/~/g, ' ')
    .replace(/[{}]/g, '')
    .replace(/\s+/g, ' ')
    .normalize('NFC')
    .trim();
}

/** "Li, Sheng and Zhiyuan Qin and others" → "S Li, Z Qin…" (at most 6 names). */
export function shortAuthors(field: string): string {
  const names = texToPlain(field.replace(/\s+/g, ' ')).split(/\s+and\s+/i).map((n) => n.trim()).filter(Boolean);
  const more = names.length > 6 || names.some((n) => n.toLowerCase() === 'others');
  const short = names
    .filter((n) => n.toLowerCase() !== 'others')
    .slice(0, 6)
    .map((n) => {
      let last: string;
      let given: string;
      if (n.includes(',')) {
        [last, given] = n.split(',', 2).map((x) => x.trim());
      } else {
        const parts = n.split(' ');
        last = parts.pop() ?? '';
        given = parts.join(' ');
      }
      const initials = given
        .split(/[\s.-]+/)
        .filter(Boolean)
        .map((g) => g[0].toUpperCase())
        .join('');
      return initials ? `${initials} ${last}` : last;
    });
  return short.join(', ') + (more ? '…' : '');
}

export function toCiteEntry(file: string, e: BibEntry): CiteEntry {
  const f = (name: string) => (e.fields[name]?.value ? texToPlain(e.fields[name].value) : '');
  const doi = e.fields.doi?.value.trim().replace(/^https?:\/\/(dx\.)?doi\.org\//i, '') || null;
  return {
    key: e.key,
    file,
    title: f('title') || e.key,
    authors: shortAuthors(e.fields.author?.value ?? e.fields.editor?.value ?? ''),
    venue: f('journal') || f('booktitle') || f('school') || f('institution') || f('publisher') || f('howpublished'),
    year: f('year') || (e.fields.date?.value ?? '').slice(0, 4),
    doi,
    url: e.fields.url?.value.trim() || null,
    abstract: f('abstract') || null,
  };
}
