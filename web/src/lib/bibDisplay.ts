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
    // Match inline math $...$ while ignoring escaped \$ currency signs.
    .replace(/(?<!\\)((?:\\\\)*)(\$(?:\\.|[^$\\])*\$)/g, (_, pre: string, m: string) =>
      pre + m.slice(1, -1).replace(/\\[a-zA-Z]+\s*/g, '').replace(/[_^]/g, ''),
    )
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

/** Splits a BibTeX author list on `and` only at brace depth 0 so `{Corp and Co}` stays intact. */
function splitBibAuthors(field: string): string[] {
  const s = field.replace(/\s+/g, ' ').trim();
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\') {
      i++;
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}' && depth > 0) depth--;
    else if (depth === 0 && /^\s+and\s+/i.test(s.slice(i))) {
      const m = /^\s+and\s+/i.exec(s.slice(i))!;
      out.push(s.slice(start, i).trim());
      i += m[0].length - 1;
      start = i + 1;
    }
  }
  if (start < s.length) out.push(s.slice(start).trim());
  return out.filter(Boolean);
}

/** "Li, Sheng and Zhiyuan Qin and others" → "S Li, Z Qin…" (at most 6 names). */
export function shortAuthors(field: string): string {
  const rawNames = splitBibAuthors(field);
  const more = rawNames.length > 6 || rawNames.some((n) => n.toLowerCase() === 'others');
  const short = rawNames
    .filter((n) => n.toLowerCase() !== 'others')
    .slice(0, 6)
    .map((raw) => {
      // Brace-wrapped corporate author like {National Institute of Standards and Technology}
      const trimmed = raw.trim();
      if (trimmed.startsWith('{') && trimmed.endsWith('}') && !trimmed.slice(1, -1).includes('{')) {
        return texToPlain(trimmed);
      }
      const n = texToPlain(trimmed);
      let last: string;
      let given: string;
      if (n.includes(',')) {
        const parts = n.split(',').map((x) => x.trim());
        last = parts[0] ?? '';
        // Handles both "Last, First" and 3-part "von Last, Jr., First"
        given = parts[parts.length - 1] ?? '';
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
