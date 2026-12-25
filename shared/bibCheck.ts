/** Checks the reference list against the paper: missing, repeated, incomplete and unused entries. */
import { asciiFold, locateBib, normalizeDoi, type PlacedEntry } from './bibtex.ts';
import { citations, commands } from './latexText.ts';
import { dirOf, normalizePath, type DocFile } from './project.ts';

export type BibIssueKind = 'missing' | 'repeated' | 'twice' | 'fields' | 'format' | 'unused';

export interface BibIssue {
  kind: BibIssueKind;
  level: 'error' | 'warning' | 'info';
  key: string;
  message: string;
  file: string;
  line: number;
  /** The entry's place in `file`, when it's one that can be removed */
  entry?: { from: number; to: number };
}

export interface BibReport {
  issues: BibIssue[];
  /** Entries in the .bib files, and how many of them the paper cites */
  entries: number;
  cited: number;
  files: string[];
}

/** "a|b": one of them is enough */
const REQUIRED: Record<string, string[]> = {
  article: ['author', 'title', 'journal|journaltitle|eprint', 'year|date'],
  book: ['author|editor', 'title', 'publisher', 'year|date'],
  inbook: ['author|editor', 'title', 'publisher', 'year|date'],
  incollection: ['author', 'title', 'booktitle', 'publisher', 'year|date'],
  inproceedings: ['author', 'title', 'booktitle|eventtitle', 'year|date'],
  conference: ['author', 'title', 'booktitle', 'year|date'],
  phdthesis: ['author', 'title', 'school|institution', 'year|date'],
  mastersthesis: ['author', 'title', 'school|institution', 'year|date'],
  thesis: ['author', 'title', 'school|institution', 'year|date'],
  techreport: ['author', 'title', 'institution', 'year|date'],
  report: ['author', 'title', 'institution', 'year|date'],
  misc: ['title|howpublished|note'],
  online: ['title', 'url|doi|eprint'],
  unpublished: ['author', 'title'],
};

const value = (e: PlacedEntry, name: string) => e.fields[name]?.value.trim() ?? '';
const plain = (s: string) => asciiFold(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const has = (e: PlacedEntry, names: string) => names.split('|').some((n) => value(e, n));
const nice = (names: string) => names.split('|')[0];
const list = (names: string[]) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]);

/** The .bib files a document loads; all of the project's when it names none that exist. */
export function bibFilesOf(main: string, docs: DocFile[], all: string[]): string[] {
  const used = new Set<string>();
  for (const d of docs) {
    for (const c of commands(d.masked, ['bibliography', 'addbibresource'])) {
      for (const n of (c.args[0]?.body ?? '').split(',')) {
        const p = normalizePath(dirOf(main) + n.trim());
        const hit = [`${p}.bib`, p].find((x) => all.includes(x));
        if (hit) used.add(hit);
      }
    }
  }
  return used.size ? [...used] : all;
}

/** Running 1-based line cursor for monotonically increasing offsets (O(N) instead of O(E*N)). */
function lineCounter(text: string): (pos: number) => number {
  let line = 1;
  let at = 0;
  return (pos: number) => {
    for (let i = text.indexOf('\n', at); i >= 0 && i < pos; i = text.indexOf('\n', i + 1)) {
      line++;
      at = i + 1;
    }
    return line;
  };
}

export function checkBibliography(docs: DocFile[], bibs: { path: string; text: string }[]): BibReport {
  const issues: BibIssue[] = [];
  const all = bibs.flatMap((b) => {
    const lineOf = lineCounter(b.text);
    return locateBib(b.text).map((e) => ({ ...e, file: b.path, line: lineOf(e.from) }));
  });
  type Placed = (typeof all)[number];
  const add = (kind: BibIssueKind, level: BibIssue['level'], e: Placed, message: string, removable = false) =>
    issues.push({ kind, level, key: e.key, message, file: e.file, line: e.line, ...(removable ? { entry: { from: e.from, to: e.to } } : {}) });

  // --- Cited, but not in the list ---
  const uses = docs.flatMap((d) => {
    const lineOf = lineCounter(d.masked);
    return citations(d.masked).map((u) => ({ ...u, file: d.path, line: lineOf(u.from) }));
  });
  const bibitems = new Set(docs.flatMap((d) => commands(d.masked, ['bibitem']).map((c) => c.args[0]?.body.trim() ?? '')));
  const keys = new Set(all.map((e) => e.key));
  const lower = new Map(all.map((e) => [e.key.toLowerCase(), e.key]));
  const reported = new Set<string>();
  for (const u of uses) {
    if (u.key === '*' || keys.has(u.key) || bibitems.has(u.key) || reported.has(u.key)) continue;
    reported.add(u.key);
    const other = lower.get(u.key.toLowerCase());
    const times = uses.filter((x) => x.key === u.key).length;
    issues.push({
      kind: 'missing',
      level: 'error',
      key: u.key,
      message: other ? `The entry is called ${other}: capital letters have to match.` : `Cited${times > 1 ? ` ${times} times` : ''}, but there's no such entry.`,
      file: u.file,
      line: u.line,
    });
  }

  // --- The same key or the same work twice ---
  const byKey = new Map<string, Placed>();
  for (const e of all) {
    const first = byKey.get(e.key.toLowerCase());
    if (first) add('repeated', 'error', e, `This key is used by another entry too (${first.file}:${first.line}). BibTeX takes only the first one.`, true);
    else byKey.set(e.key.toLowerCase(), e);
  }
  const cited = new Set(uses.map((u) => u.key));
  const everything = cited.has('*');
  const isCited = (e: Placed) => everything || cited.has(e.key);
  const works = new Map<string, Placed>();
  for (const e of byKey.values()) {
    const doi = normalizeDoi(value(e, 'doi'))?.toLowerCase();
    const title = plain(value(e, 'title'));
    const year = (value(e, 'year') || value(e, 'date')).slice(0, 4);
    const ids = [doi ? `doi:${doi}` : '', title.length > 15 ? `title:${title}:${year}` : ''].filter(Boolean);
    const same = ids.map((id) => works.get(id)).find(Boolean);
    // Two parts of one series can share a title, but not when their DOIs differ
    const otherDoi = same && normalizeDoi(value(same, 'doi'))?.toLowerCase();
    if (same && !(doi && otherDoi && doi !== otherDoi)) {
      const both = isCited(e) && isCited(same);
      add('twice', 'warning', e, `The same work as ${same.key}${both ? '; both are cited, so it gets two numbers' : ''}.`, !isCited(e));
    }
    for (const id of ids) if (!works.has(id)) works.set(id, e);
  }

  // --- Each entry ---
  for (const e of byKey.values()) {
    const missing = (REQUIRED[e.type] ?? []).filter((n) => !has(e, n) && !(n.startsWith('author') && value(e, 'crossref'))).map(nice);
    if (missing.length && !value(e, 'crossref')) add('fields', isCited(e) ? 'warning' : 'info', e, `No ${list(missing)}.`);
    else if (e.type === 'article' && isCited(e) && !has(e, 'volume|pages|doi|eprint|note')) add('fields', 'info', e, 'No volume, pages or DOI.');
    const year = value(e, 'year');
    if (year && !e.fields.year.bare && !/\d{4}/.test(year) && !/press|submitted|accepted|forthcoming|preprint|n\.?\s?d/i.test(year)) add('format', 'warning', e, `The year "${year}" doesn't look like one.`);
    for (const f of ['title', 'journal', 'booktitle', 'publisher', 'author']) {
      if (/(^|[^\\])&/.test(value(e, f))) add('format', 'error', e, `A bare & in the ${f} stops LaTeX; write \\&.`);
      else if (/(^|[^\\])%/.test(value(e, f))) add('format', 'error', e, `A bare % in the ${f} hides the rest of the line; write \\%.`);
    }
    if (/;/.test(value(e, 'author')) || (value(e, 'author').match(/,/g)?.length ?? 0) > 2 + 2 * (value(e, 'author').match(/\sand\s/g)?.length ?? 0)) {
      add('format', 'warning', e, 'Authors have to be separated with "and", not with commas.');
    }
    if (/\bet\.? al\b/i.test(value(e, 'author'))) add('format', 'warning', e, 'Write "and others" instead of "et al." in the authors.');
    if (!isCited(e)) add('unused', 'info', e, value(e, 'title').replace(/[{}]/g, '').slice(0, 90) || 'No title', true);
  }
  return { issues, entries: all.length, cited: [...byKey.values()].filter(isCited).length, files: bibs.map((b) => b.path) };
}

/** A .bib text without the entries at these places (deduplicates overlapping/repeated spans). */
export function removeEntries(text: string, spans: { from: number; to: number }[]): string {
  const merged: { from: number; to: number }[] = [];
  for (const s of [...spans].sort((a, b) => a.from - b.from || a.to - b.to)) {
    const prev = merged.at(-1);
    if (prev && s.from <= prev.to) prev.to = Math.max(prev.to, s.to);
    else merged.push({ from: s.from, to: s.to });
  }
  let out = text;
  for (let i = merged.length - 1; i >= 0; i--) {
    const s = merged[i];
    const after = /^,?[ \t]*(?:\r?\n[ \t]*)*/.exec(out.slice(s.to))![0].length;
    out = out.slice(0, s.from) + out.slice(s.to + after);
  }
  return out.replace(/(?:\r?\n){3,}$/, '\n');
}
