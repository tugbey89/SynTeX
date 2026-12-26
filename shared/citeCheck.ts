/**
 * Checking citations against the cited papers, the part without AI: the sentences that cite
 * something, which PDF belongs to which .bib entry, and whether a quoted passage really stands in
 * the PDF. Shared by the server and the interface.
 */
import { asciiFold, normalizeDoi } from './bibtex.ts';
import { citeCommands, commands, lineAt } from './latexText.ts';
import type { DocFile } from './project.ts';

/** supports: the source says it; partly: some of it, or under other conditions; contradicts; not-found: the text doesn't show it */
export type Verdict = 'supports' | 'partly' | 'contradicts' | 'not-found';
export const VERDICTS: Verdict[] = ['supports', 'partly', 'contradicts', 'not-found'];

// --- Sentences that cite something ---------------------------------------------------

export interface CitePlace {
  file: string;
  from: number;
  to: number;
  line: number;
  /** Every key the sentence cites, once each */
  keys: string[];
  /** The sentence's LaTeX on one line; ⟦key,key⟧ stands for each citation */
  sentence: string;
  /** What stands before and after it in the paragraph */
  before: string;
  after: string;
}

const HEADING = /^(?:part|chapter|(?:sub)*section|(?:sub)?paragraph|[a-zA-Z]*heading)$/;
/** A full stop after these doesn't end a sentence ("A. Smith" is a name, "300 K." isn't) */
const ABBREVIATION = /(?:\b(?:[Ee]\.g|[Ii]\.e|al|[Ff]igs?|[Rr]efs?|[Ee]qs?|[Ss]ecs?|[Tt]abs?|vs|[Cc]f|approx|resp|Nos?|nos?|[Vv]ol|pp?|Dr|Prof|ca|Suppl)|(?<![\d~}$])[ (][A-Z])$/;
const CONTEXT = 700;

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

/** The citing sentences of a document's files, in reading order. */
export function citePlaces(docs: DocFile[]): CitePlace[] {
  return docs.flatMap((d) => placesIn(d));
}

/** Every sentence of the running text, citing or not; formulas on their own, tables and code are left out. */
export function sentencePlaces(docs: DocFile[]): CitePlace[] {
  return docs.flatMap((d) => placesIn(d, true));
}

const NO_PROSE = /^(?:equation|align|alignat|gather|multline|eqnarray|displaymath|math|subequations|tabular[a-zA-Z]*|array|longtable|tikzpicture|verbatim|lstlisting|minted|algorithm[a-z]*|thebibliography|filecontents|CCSXML)\*?$/;

function placesIn({ path, text, masked }: DocFile, all = false): CitePlace[] {
  const begin = masked.indexOf('\\begin{document}');
  const end = masked.indexOf('\\end{document}');
  const first = begin < 0 ? 0 : begin;
  const last = end < 0 ? masked.length : end;
  const cites = citeCommands(masked).filter((c) => c.name !== 'nocite' && c.uses.length && c.from >= first && c.from < last);
  if (!cites.length && !all) return [];

  // What a sentence can't run across: blank lines (a comment's line isn't one), headings, environments, items
  const breaks: [number, number][] = [[0, first]];
  for (const m of text.matchAll(/\n[ \t\r]*\n/g)) breaks.push([m.index, m.index + m[0].length]);
  for (const c of commands(masked, HEADING, 1)) if (c.args[0]) breaks.push([c.from, c.end]);
  const open: { name: string; from: number }[] = [];
  const skipped: [number, number][] = [];
  for (const c of commands(masked, ['begin', 'end'], 2)) {
    breaks.push([c.from, c.end]);
    const name = c.args[0]?.body.trim() ?? '';
    if (!all || !NO_PROSE.test(name)) continue;
    if (c.name === 'begin') open.push({ name, from: c.from });
    else if (open.at(-1)?.name === name) skipped.push([open.pop()!.from, c.end]);
  }
  for (const c of commands(masked, ['item', 'caption', 'captionof', 'bibitem', 'footnotetext'], 0)) breaks.push([c.from, c.end]);
  for (const m of masked.matchAll(/\\\\(?:\[[^\]\n]*\])?|\\\[|\\\]|\$\$/g)) breaks.push([m.index, m.index + m[0].length]);
  breaks.push([last, masked.length]);
  // A break that holds a citation (\section{… \cite{a}}) must not swallow it
  const cuts = breaks.filter(([a, b]) => a === 0 || !cites.some((c) => c.from >= a && c.end <= b)).sort((a, b) => a[0] - b[0]);

  const out: CitePlace[] = [];
  let from = 0;
  let i = 0;
  const block = (a: number, b: number) => {
    const mine: typeof cites = [];
    while (i < cites.length && cites[i].from < b) mine.push(cites[i++]);
    if (!mine.length && (!all || skipped.some(([x, y]) => a >= x && b <= y))) return;
    const show = (x: number, y: number) => {
      let s = '';
      let at = x;
      for (const c of mine) {
        if (c.from < x || c.end > y) continue;
        s += masked.slice(at, c.from) + `⟦${c.uses.map((u) => u.key).join(',')}⟧`;
        at = c.end;
      }
      return oneLine(s + masked.slice(at, y));
    };
    const ends = sentenceEnds(masked, a, b, mine);
    let start = a;
    for (const e of ends) {
      const here = mine.filter((c) => c.from >= start && c.from < e);
      if (here.length || (all && /\p{L}{2}/u.test(masked.slice(start, e)))) {
        const lead = /^[\s{}]*/.exec(masked.slice(start, e))![0].length;
        const tail = /[\s{}]*$/.exec(masked.slice(start, e))![0].length;
        const to = Math.max(e - tail, here.at(-1)?.end ?? 0);
        out.push({
          file: path,
          from: Math.min(start + lead, here[0]?.from ?? Infinity),
          to,
          line: 0,
          keys: [...new Set(here.flatMap((c) => c.uses.map((u) => u.key)))],
          sentence: show(start + lead, to),
          before: show(a, start).slice(-CONTEXT),
          after: show(e, b).slice(0, CONTEXT / 2),
        });
      }
      start = e;
    }
  };
  for (const [a, b] of cuts) {
    if (a > from) block(from, a);
    from = Math.max(from, b);
  }
  if (from < last) block(from, last);
  for (const p of out) p.line = lineAt(text, p.from);
  return out;
}

/** Where the sentences between a and b end; the last end is b. */
function sentenceEnds(masked: string, a: number, b: number, cites: { from: number; end: number }[]): number[] {
  const out: number[] = [];
  const re = /[.!?]/g;
  re.lastIndex = a;
  for (let m = re.exec(masked); m && m.index < b; m = re.exec(masked)) {
    if (cites.some((c) => c.from <= m!.index && m!.index < c.end)) continue;
    let at = m.index + 1;
    // Closing brackets and quotes, and citations written after the full stop, belong to the sentence
    for (;;) {
      const close = /^['’”")\]}]+/.exec(masked.slice(at, at + 8));
      if (close) at += close[0].length;
      const gap = /^[~\s]*/.exec(masked.slice(at, at + 20))![0].length;
      const cite = cites.find((c) => c.from === at + gap);
      if (cite && (gap === 0 || isAfterStop(masked, cite, b))) at = cite.end;
      else if (!close) break;
    }
    const next = /^\s+(\S)/.exec(masked.slice(at, at + 200));
    if (at < b && (!next || /[a-z,;]/.test(next[1]))) continue;
    if (m[0] === '.' && ABBREVIATION.test(masked.slice(Math.max(a, m.index - 12), m.index))) continue;
    out.push(Math.min(at, b));
    re.lastIndex = at;
  }
  if (out.at(-1) !== b) out.push(b);
  return out;
}

/** "text. \cite{a} Next": the citation closes the sentence before it, when a new one starts right after. */
const isAfterStop = (masked: string, cite: { end: number }, b: number) => cite.end >= b || /^\s+[A-Z\\]/.test(masked.slice(cite.end, cite.end + 20)) || !masked.slice(cite.end, b).trim();

// --- Changing a citation ------------------------------------------------------------------

/** The sentence (as citePlaces() gives it) with one key put in place of another */
export const renameKey = (sentence: string, old: string, next: string) =>
  sentence.replace(/⟦([^⟧]*)⟧/g, (_, keys: string) => `⟦${keys.split(',').map((k) => (k === old ? next : k)).join()}⟧`);

/** The file's text with `next` cited in the sentence in place of `old`, or (`beside`) together with it. */
export function replaceCite(text: string, masked: string, place: { from: number; to: number }, old: string, next: string, beside = false): string {
  const uses = citeCommands(masked).filter((c) => c.from >= place.from && c.end <= place.to).flatMap((c) => c.uses.filter((u) => u.key === old));
  for (const u of uses.sort((a, b) => b.from - a.from)) {
    text = `${text.slice(0, u.from)}${beside ? `${old},${next}` : next}${text.slice(u.from + old.length)}`;
  }
  return text;
}

/** The file's text with a citation added at the end of a sentence, with the command the paper cites with. */
export function addCite(text: string, masked: string, place: { from: number; to: number }, key: string): string {
  const names = citeCommands(masked).map((c) => c.name).filter((n) => /^(?:cite|citep|parencite|autocite|supercite|cites)$/.test(n));
  const name = names.sort((a, b) => names.filter((n) => n === b).length - names.filter((n) => n === a).length)[0] ?? 'cite';
  const end = place.from + text.slice(place.from, place.to).trimEnd().length;
  const at = /[.!?;:]$/.test(text.slice(place.from, end)) ? end - 1 : end;
  return `${text.slice(0, at)}~\\${name}{${key}}${text.slice(at)}`;
}

// --- LaTeX as readable text ------------------------------------------------------------

const SIGNS: Record<string, string> = {
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε', zeta: 'ζ', eta: 'η', theta: 'θ', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', rho: 'ρ', sigma: 'σ',
  tau: 'τ', phi: 'φ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω', Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Sigma: 'Σ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
  times: '×', cdot: '·', sim: '∼', approx: '≈', simeq: '≈', pm: '±', mp: '∓', leq: '≤', le: '≤', geq: '≥', ge: '≥', ll: '≪', gg: '≫', circ: '°', degree: '°', AA: 'Å', angstrom: 'Å', parallel: '∥', perp: '⊥',
  infty: '∞', rightarrow: '→', to: '→', ldots: '…', dots: '…', percent: '%', i: 'ı', ss: 'ß', o: 'ø', O: 'Ø', l: 'ł', L: 'Ł', ae: 'æ', AE: 'Æ',
};
const ACCENTS: Record<string, string> = {
  '"': '\u0308', "'": '\u0301', '`': '\u0300', '^': '\u0302', '~': '\u0303', '=': '\u0304', '.': '\u0307', u: '\u0306', v: '\u030c', H: '\u030b', c: '\u0327', r: '\u030a', k: '\u0328',
};
const RAISED: Record<string, string> = { 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹', '+': '⁺', '-': '⁻', '−': '⁻' };

/** A sentence of citePlaces() to read: commands gone, simple formulas as text, citations as `cite` writes them or left out. */
export function readable(tex: string, cite?: (keys: string[]) => string): string {
  return tex
    .replace(/⟦([^⟧]*)⟧/g, (all, keys: string) => cite?.(keys.split(',')) || all)
    .replace(/(\b(?:Refs?|References?)\.?)[~\s]*⟦[^⟧]*⟧/g, '$1 […]')
    .replace(/[~\s]*⟦[^⟧]*⟧/g, '')
    .replace(/\\(?:label|ref|eqref|autoref|[cC]ref|pageref|vspace|hspace|includegraphics)\*?(?:\[[^\]]*\])?\{[^{}]*\}/g, '')
    .replace(/\\(?:SI|qty)\{([^{}]*)\}\{([^{}]*)\}/g, '$1 $2')
    .replace(/\\(?:href|textcolor|color)\{[^{}]*\}/g, '')
    .replace(/\\([cuvHkr](?=\s*\{|\s)|["'`^~=.])\s*\{?\\?([A-Za-z])\}?/g, (_, a: string, c: string) => (c + ACCENTS[a]).normalize('NFC'))
    .replace(/\\[,;: ]/g, ' ')
    .replace(/\\!/g, '')
    .replace(/\\([a-zA-Z]+)\*?\s*/g, (_, c: string) => SIGNS[c] ?? '')
    .replace(/\^\s*(?:\{\s*([+\-−]?\d+)\s*\}|(\d))/g, (_, a?: string, b?: string) => [...(a ?? b)!].map((x) => RAISED[x]).join(''))
    .replace(/\\([%&#_$])/g, '\ue000$1')
    .replace(/(?<!\ue000)[{}$^_]/g, '')
    .replace(/(?<!\ue000)&/g, '|')
    .replace(/\ue000/g, '')
    .replace(/~/g, ' ')
    .replace(/---/g, '—')
    .replace(/--/g, '–')
    .replace(/``|''/g, '"')
    .replace(/\s+/g, ' ')
    .replace(/\s+([.,;:)])/g, '$1')
    .trim();
}

// --- The numbers of the references ---------------------------------------------------------

/**
 * The number each reference has in the compiled document, from its .aux file. Null when the
 * document cites by author and year: its list has no numbers to go by.
 */
export function citeNumbers(aux: string, tex: string): Record<string, string> | null {
  const out: Record<string, string> = {};
  let years = false;
  // LaTeX: \bibcite{key}{12}; natbib: \bibcite{key}{{12}{2020}{{Li et al.}}{{Li, Wu}}}
  for (const m of aux.matchAll(/^\\bibcite\{([^{}]+)\}\{(?:\{([^{}]*)\}\{([^{}]*)\}|([^{}]*)\})/gm)) {
    const label = m[2] ?? m[4];
    if (/^[\w.+*-]{1,8}$/.test(label)) out[m[1]] = label;
    if (m[3]) years = true;
  }
  // Without years natbib can only number; with them it depends on how it was loaded
  return years && citesByYear(tex) ? null : out;
}

function citesByYear(tex: string): boolean {
  const code = tex.replace(/(?<!\\)%.*/g, '');
  const styles = [...code.matchAll(/\\setcitestyle\s*\{([^}]*)\}/g)].map((m) => m[1]).join();
  const natbib = /\\usepackage\s*(?:\[([^\]]*)\])?\s*\{[^}]*\bnatbib\b[^}]*\}/.exec(code);
  const [, options = '', name = ''] = /\\documentclass\s*(?:\[([^\]]*)\])?\s*\{([^}]*)\}/.exec(code) ?? [];
  for (const o of [styles, natbib?.[1] ?? '', options]) {
    if (/\b(?:numbers|super)\b/.test(o)) return false;
    if (/\bauthoryear\b/.test(o)) return true;
  }
  // natbib's own default is author and year; most classes that load it themselves number
  return !!natbib || /^\s*(?:aastex|mnras|agu|copernicus|emulateapj)/.test(name);
}

/** The numbers of a citation as the PDF has them: "[3, 6–8]" */
export function citeLabel(keys: string[], numbers: Record<string, string>): string {
  const labels = keys.map((k) => numbers[k] ?? '?');
  if (labels.every((l) => l === '?')) return '';
  if (labels.every((l) => /^\d+$/.test(l))) labels.sort((a, b) => Number(a) - Number(b));
  const parts: string[] = [];
  for (let i = 0; i < labels.length; i++) {
    let j = i;
    while (/^\d+$/.test(labels[i]) && Number(labels[j + 1]) === Number(labels[j]) + 1) j++;
    if (j - i >= 2) {
      parts.push(`${labels[i]}–${labels[j]}`);
      i = j;
    } else parts.push(labels[i]);
  }
  return `[${parts.join(', ')}]`;
}

// --- The folder of PDFs, and which PDF is which source -------------------------------------

/** The name given to a new folder; an existing one may be spelled a little differently */
export const PDF_FOLDER = 'pdf_of_references';
const PDF_FOLDER_RE = /^(?:pdfs?[ _-]*(?:of|for)?[ _-]*(?:the[ _-]*)?ref(?:er[ae]nces?|s)?|ref(?:er[ae]nces?|s)?[ _-]*pdfs?)$/i;

/** The folder with the cited papers' PDFs: next to the main file, or else at the top of the project. */
export function pdfFolder(main: string, folders: string[]): { path: string; exists: boolean } {
  const dir = main.slice(0, main.lastIndexOf('/') + 1);
  for (const at of new Set([dir, ''])) {
    const here = folders.filter((f) => f.startsWith(at) && !f.slice(at.length).includes('/') && PDF_FOLDER_RE.test(f.slice(at.length)));
    const hit = here.find((f) => f.slice(at.length) === PDF_FOLDER) ?? here[0];
    if (hit) return { path: hit, exists: true };
  }
  return { path: dir + PDF_FOLDER, exists: false };
}

/** A cited work as its .bib entry gives it, in plain text */
export interface CitedWork {
  key: string;
  title: string;
  authors: string;
  year: string;
  doi: string | null;
  eprint: string | null;
  abstract: string | null;
}

/** A PDF of the folder. `head`: the text of its first two pages; null until it was read */
export interface SourcePdf {
  path: string;
  size: number;
  mtime: number;
  head: string[] | null;
  /** Letters in the whole PDF: next to none in a scanned one */
  chars: number;
  pages: number;
}

/** Below this a PDF has no text to speak of (scanned pages) */
export const MIN_TEXT = 1500;

const fold = (s: string) => asciiFold(s.normalize('NFKC')).toLowerCase();
const letters = (s: string) => fold(s).replace(/[^\p{L}\p{N}]+/gu, '');
const wordsOf = (s: string): string[] => fold(s.replace(/(\p{L})[-‐]\s*\n\s*(?=\p{Ll})/gu, '$1')).match(/\p{L}+|\p{N}+/gu) ?? [];

/** Most of the title's words, in order and close together (formulas and hyphens can spoil a few). */
function hasTitle(title: string[], text: string[], share = 0.8): boolean {
  const n = title.length;
  if (n < 3) return false;
  const first = new Set(title.slice(0, 3));
  for (let i = 0; i < text.length; i++) {
    if (!first.has(text[i])) continue;
    const near = text.slice(i, i + n + 4);
    // Longest common subsequence
    let row = new Array<number>(near.length + 1).fill(0);
    for (const w of title) {
      const next = [0];
      for (let j = 0; j < near.length; j++) next.push(near[j] === w ? row[j] + 1 : Math.max(row[j + 1], next[j]));
      row = next;
    }
    if (row.at(-1)! >= Math.max(3, Math.ceil(share * n))) return true;
  }
  return false;
}

/** How surely the PDF is this work: 0 = it isn't. */
function pdfScore(work: CitedWork, head: string[]): number {
  const page = head[0] ?? '';
  const title = wordsOf(work.title);
  const key = letters(work.title);
  if (key.length >= 12 && letters(page.slice(0, 3000)).includes(key)) return 5;
  const ids = page.toLowerCase().replace(/\s+/g, '');
  const doi = work.doi && normalizeDoi(work.doi)?.toLowerCase();
  // Not the start of a longer DOI
  if (doi && new RegExp(`${doi.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?!\\d)`).test(ids)) return 4;
  const eprint = work.eprint?.toLowerCase().replace(/^arxiv:/, '').replace(/v\d+$/, '');
  if (eprint && /\d{4}\.\d{4,5}|[a-z-]+\/\d{7}/.test(eprint) && ids.includes(eprint)) return 4;
  if (hasTitle(title, wordsOf(page.slice(0, 4000)))) return 3;
  if (key.length >= 25 && letters(head.join(' ')).includes(key)) return 2;
  // A preprint under a somewhat different title: the first author has to be there too
  const author = fold(work.authors.split(',')[0]).match(/\p{L}{3,}/gu)?.at(-1);
  const top = wordsOf(page.slice(0, 2000));
  if (author && title.length >= 8 && top.includes(author) && hasTitle(title, top, 0.6)) return 1;
  return 0;
}

/** Whether a PDF is this work, from the text of its first pages */
export const isPdfOf = (work: CitedWork, head: string[]) => pdfScore(work, head) > 0;

/**
 * Which PDF is which cited work. `chosen` are the user's own choices (null: none of them).
 * A PDF is given to the work it fits best, so a paper that only mentions another's title isn't taken for it.
 */
export function matchPdfs(works: CitedWork[], pdfs: SourcePdf[], chosen: Record<string, string | null> = {}): Map<string, string> {
  const out = new Map<string, string>();
  const there = new Set(pdfs.map((p) => p.path));
  const open = works.filter((w) => {
    const c = chosen[w.key];
    if (c && there.has(c)) out.set(w.key, c);
    return c === undefined || (c !== null && !there.has(c));
  });
  const pairs: { key: string; pdf: SourcePdf; score: number }[] = [];
  for (const pdf of pdfs) {
    if (!pdf.head) continue;
    const scored = open.map((w) => ({ key: w.key, pdf, score: pdfScore(w, pdf.head!) })).filter((x) => x.score);
    const best = Math.max(0, ...scored.map((x) => x.score));
    pairs.push(...scored.filter((x) => x.score === best));
  }
  // Two copies of a paper: the one with text, then the one that fits better, then the longer one
  pairs.sort((a, b) => Number(b.pdf.chars >= MIN_TEXT) - Number(a.pdf.chars >= MIN_TEXT) || b.score - a.score || b.pdf.chars - a.pdf.chars || a.pdf.path.localeCompare(b.pdf.path));
  for (const p of pairs) if (!out.has(p.key)) out.set(p.key, p.pdf.path);
  return out;
}

// --- Is the quoted passage in the source? ----------------------------------------------------

export interface Found {
  /** From 1 */
  page: number;
  /** The passage as the source has it */
  text: string;
}

const MAX_QUOTE = 700;
const MIN_PIECE = 40;
const NEGATIVE = new Set(['not', 'no', 'never', 'cannot', 'without']);

/** A source's text, to look passages up in. Line breaks, hyphens, spaces and signs don't matter. */
export class SourceText {
  private readonly text: string;
  private readonly starts: number[] = [];
  private readonly key: string;
  private readonly where: number[];

  constructor(pages: string[]) {
    let text = '';
    for (const p of pages) {
      this.starts.push(text.length);
      text += `${p}\n`;
    }
    this.text = text;
    [this.key, this.where] = squash(text);
  }

  private exact(quote: string): Found | null {
    const [q] = squash(quote);
    if (q.length < 12) return null;
    const i = this.key.indexOf(q);
    if (i < 0) return null;
    let from = this.where[i];
    let to = this.where[i + q.length - 1] + 1;
    while (from > 0 && !/\s/.test(this.text[from - 1])) from--;
    while (to < this.text.length && !/\s/.test(this.text[to])) to++;
    return { page: this.starts.findLastIndex((s) => s <= from) + 1, text: unbreak(this.text.slice(from, to)) };
  }

  /** The whole passage, else its longest sentence that is there, else the sentence closest to it. */
  find(quote: string): Found | null {
    const pieces = quote.split(/\s*(?:\.{3}|…)\s*|(?<=[.!?])\s+/).filter((x) => x.length >= MIN_PIECE).sort((a, b) => b.length - a.length);
    for (const x of [quote, ...pieces]) {
      const hit = this.exact(x);
      if (hit && hit.text.length <= MAX_QUOTE) return hit;
    }
    return this.near(quote);
  }

  /** The passage may have a unit, a symbol or a word written differently; its numbers and negations have to agree. */
  private near(quote: string): Found | null {
    const said = plainWords(quote);
    if (said.length < 6) return null;
    const numbers = figures(quote);
    const negative = said.some((w) => NEGATIVE.has(w));
    const lines = this.sentences();
    let best = 0.6;
    let found: Found | null = null;
    for (let i = 0; i < lines.length; i++) {
      for (const s of [lines[i], ...(lines[i + 1] ? [{ page: lines[i].page, text: `${lines[i].text} ${lines[i + 1].text}` }] : [])]) {
        const have = plainWords(s.text);
        const common = overlap(said, have);
        const share = (2 * common) / (said.length + have.length);
        if (share <= best || common < 0.75 * said.length || s.text.length > MAX_QUOTE) continue;
        const there = figures(s.text);
        if ([...numbers].some((x) => !there.has(x)) || negative !== have.some((w) => NEGATIVE.has(w))) continue;
        best = share;
        found = s;
      }
    }
    return found;
  }

  private lines: Found[] | null = null;
  /** The text in sentences; short ones are joined to the next */
  sentences(): Found[] {
    if (this.lines) return this.lines;
    const out: Found[] = [];
    this.starts.forEach((start, i) => {
      let part = '';
      for (const piece of unbreak(this.text.slice(start, this.starts[i + 1])).split(/(?<=[.!?])\s+/)) {
        part = `${part} ${piece}`.trim();
        if (part.length < MIN_PIECE) continue;
        out.push({ page: i + 1, text: part.slice(0, MAX_QUOTE) });
        part = '';
      }
      if (part) out.push({ page: i + 1, text: part });
    });
    return (this.lines = out);
  }
}

/** Letters and digits only, with each one's place in the text */
function squash(text: string): [string, number[]] {
  let key = '';
  const where: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c <= ' ') continue;
    // "3 x 3" and "3 × 3"
    if ((c === 'x' || c === 'X') && /\d\s*$/.test(text.slice(Math.max(0, i - 3), i)) && /^\s*\d/.test(text.slice(i + 1, i + 4))) continue;
    for (const d of c.normalize('NFKC').toLowerCase()) {
      if (!/[\p{L}\p{N}.]/u.test(d)) continue;
      key += d;
      where.push(i);
    }
  }
  return [key.endsWith('.') ? key.slice(0, -1) : key, where];
}

/** One line of text; words hyphenated at a line's end are put together. */
export const unbreak = (s: string) => s.replace(/(\p{L})[-‐]\n\s*(?=\p{Ll})/gu, '$1').replace(/[\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim();

const UNITS = new Set(['wm', 'mk', 'wmk', 'w', 'm', 'k']);
const plainWords = (s: string) => (fold(s).replace(/κ/g, 'k').match(/\p{L}+/gu) ?? []).filter((w) => w.length > 1 && !UNITS.has(w));
const figures = (s: string) => new Set((s.match(/\d+(?:\.\d+)?/g) ?? []).filter((x) => x.length > 1));
function overlap(a: string[], b: string[]): number {
  const left = new Map<string, number>();
  for (const w of b) left.set(w, (left.get(w) ?? 0) + 1);
  let common = 0;
  for (const w of a) {
    const k = left.get(w) ?? 0;
    if (k) {
      common++;
      left.set(w, k - 1);
    }
  }
  return common;
}

/** How many of the words (searchWords) the text has */
export function relevance(text: string, words: Iterable<string>): number {
  const have = new Set(plainWords(text));
  const nums = figures(text);
  let score = 0;
  for (const w of words) if (have.has(w) || nums.has(w)) score++;
  return score;
}
export const searchWords = (s: string) => new Set([...plainWords(s).filter((w) => w.length > 3), ...figures(s)]);
