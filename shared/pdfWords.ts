/**
 * Finding the word under the pointer in a PDF page, from the page's text runs (pdf.js text
 * content). The pages are drawn on a canvas with no text layer, so the word is worked out from
 * where each run sits and how wide it is.
 */

/** One run of text in page coordinates at scale 1 (points, y down from the page's top). */
export interface TextRun {
  str: string;
  /** Left end of the baseline */
  x: number;
  y: number;
  /** Advance width of the whole run */
  w: number;
  /** Font size */
  h: number;
  /** The line ends after this run */
  eol: boolean;
}

/** One character with its box; ch is ' ' or '\n' for the gaps pdf.js leaves out between runs. */
export interface Glyph {
  ch: string;
  x0: number;
  x1: number;
  top: number;
  bottom: number;
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface WordHit {
  word: string;
  /** The word's boxes, one per line (two when it is hyphenated across a line break) */
  boxes: Box[];
  /** The sentence the word is in, for translating it in context */
  context: string;
}

/** A word in the dictionary's sense: Latin letters with inner apostrophes. */
export const WORD_RE = /^\p{Script=Latin}+(?:['’]\p{Script=Latin}+)*$/u;

const LETTER = /[\p{Script=Latin}\p{M}]/u;
const HYPHEN = /^[-‐\u00AD]$/;
const APOSTROPHE = /['’]/;

/**
 * Lays the runs out character by character. measure gives each character's relative width in a
 * typical font, so a run's width is shared out roughly as the real font does; without it every
 * character gets the same share.
 */
export function layoutGlyphs(runs: TextRun[], measure?: (s: string) => number[]): Glyph[] {
  const out: Glyph[] = [];
  let prev: TextRun | null = null;
  let lineBreak = false;
  for (const r of runs) {
    if (!r.str) {
      if (r.eol) lineBreak = true;
      continue;
    }
    if (prev) {
      const prevEnd = prev.x + prev.w;
      const otherLine = Math.abs(r.y - prev.y) > Math.max(prev.h, r.h) * 0.35;
      const gap = r.x - prevEnd;
      const h = Math.max(prev.h, r.h);
      if (lineBreak || otherLine || r.x < prevEnd - h) out.push(sep('\n', prev));
      else if (gap > h * 0.12) out.push(sep(' ', prev, r.x));
    }
    const chars = [...r.str];
    const rel = measure?.(r.str) ?? chars.map(() => 1);
    const total = rel.reduce((a, b) => a + b, 0) || 1;
    let x = r.x;
    chars.forEach((ch, i) => {
      const w = (r.w * rel[i]) / total;
      out.push({ ch, x0: x, x1: x + w, top: r.y - r.h * 0.85, bottom: r.y + r.h * 0.3 });
      x += w;
    });
    prev = r;
    lineBreak = r.eol;
  }
  return out;
}

function sep(ch: ' ' | '\n', after: TextRun, until?: number): Glyph {
  const x = after.x + after.w;
  return { ch, x0: x, x1: until ?? x, top: after.y - after.h * 0.85, bottom: after.y + after.h * 0.3 };
}

const isLetter = (g: Glyph | undefined) => !!g && LETTER.test(g.ch);

/** Index of the glyph under the point, or -1. A point just past a character still counts. */
function glyphAt(glyphs: Glyph[], px: number, py: number): number {
  let best = -1;
  let bestD = Infinity;
  glyphs.forEach((g, i) => {
    if (g.ch === ' ' || g.ch === '\n' || py < g.top || py > g.bottom) return;
    const d = px < g.x0 ? g.x0 - px : px > g.x1 ? px - g.x1 : 0;
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  });
  return bestD <= 1 ? best : -1;
}

/**
 * The word at a point. A word split by a hyphen at a line's end is joined ("transla-" + "tion");
 * other hyphens, digits and symbols end a word. Returns null off text or on a non-word.
 */
export function wordAt(glyphs: Glyph[], px: number, py: number): WordHit | null {
  const at = glyphAt(glyphs, px, py);
  if (at < 0 || !isLetter(glyphs[at])) return null;

  const inWord = (i: number) =>
    isLetter(glyphs[i]) || (APOSTROPHE.test(glyphs[i]?.ch ?? '') && isLetter(glyphs[i - 1]) && isLetter(glyphs[i + 1]));
  let start = at;
  let end = at;
  while (inWord(start - 1)) start--;
  while (inWord(end + 1)) end++;

  // Pieces of the word: [first, last] glyph ranges, more than one across a hyphenated line break
  const pieces: [number, number][] = [[start, end]];
  // "…transla-\ntion": continue onto the next line
  if (HYPHEN.test(glyphs[end + 1]?.ch ?? '') && glyphs[end + 2]?.ch === '\n' && isLetter(glyphs[end + 3])) {
    let e = end + 3;
    while (inWord(e + 1)) e++;
    pieces.push([end + 3, e]);
  }
  // "tion" after "transla-\n": take the start from the line before
  if (glyphs[start - 1]?.ch === '\n' && HYPHEN.test(glyphs[start - 2]?.ch ?? '') && isLetter(glyphs[start - 3])) {
    let s = start - 3;
    while (inWord(s - 1)) s--;
    pieces.unshift([s, start - 3]);
  }

  let word = pieces.map(([a, b]) => glyphs.slice(a, b + 1).map((g) => g.ch).join('')).join('').normalize('NFC');
  // "graphene's" → "graphene"
  word = word.replace(/['’]s$/i, '');
  if ([...word].length < 2 || !WORD_RE.test(word)) return null;

  const boxes = pieces.map(([a, b]) => {
    const gs = glyphs.slice(a, b + 1);
    const x = Math.min(...gs.map((g) => g.x0));
    const y = Math.min(...gs.map((g) => g.top));
    return { x, y, w: Math.max(...gs.map((g) => g.x1)) - x, h: Math.max(...gs.map((g) => g.bottom)) - y };
  });
  return { word, boxes, context: sentenceAround(glyphs, pieces[0][0], pieces.at(-1)![1]) };
}

/** The sentence around glyphs start..end, with line-break hyphens joined; at most ~600 characters. */
export function sentenceAround(glyphs: Glyph[], start: number, end: number): string {
  const LIMIT = 300;
  let s = start;
  for (let n = 0; s > 0 && n < LIMIT; s--, n++) {
    const c = glyphs[s - 1].ch;
    const next = glyphs[s]?.ch;
    if ((c === '.' || c === '!' || c === '?') && (next === ' ' || next === '\n')) break;
  }
  let e = end;
  for (let n = 0; e < glyphs.length - 1 && n < LIMIT; e++, n++) {
    const c = glyphs[e].ch;
    const next = glyphs[e + 1]?.ch;
    if ((c === '.' || c === '!' || c === '?') && (next === ' ' || next === '\n')) break;
  }
  return textOf(glyphs, s, e);
}

/** The text of glyphs start..end as one line: line breaks become spaces, line-break hyphens are dropped. */
export function textOf(glyphs: Glyph[], start: number, end: number): string {
  let text = '';
  for (let i = start; i <= end; i++) {
    const g = glyphs[i];
    if (HYPHEN.test(g.ch) && glyphs[i + 1]?.ch === '\n' && isLetter(glyphs[i - 1]) && isLetter(glyphs[i + 2])) {
      i++; // drop the hyphen and the line break
      continue;
    }
    text += g.ch === '\n' ? ' ' : g.ch;
  }
  return text.normalize('NFC').replace(/\s+/g, ' ').trim();
}

/**
 * The glyph a drag point stands for: on the line under the point the nearest character, and
 * between lines or beside the text the nearest line's. -1 on a page without text.
 */
export function glyphNear(glyphs: Glyph[], px: number, py: number): number {
  let best = -1;
  let bestDy = Infinity;
  let bestDx = Infinity;
  glyphs.forEach((g, i) => {
    if (g.ch === ' ' || g.ch === '\n') return;
    const dy = py < g.top ? g.top - py : py > g.bottom ? py - g.bottom : 0;
    const dx = px < g.x0 ? g.x0 - px : px > g.x1 ? px - g.x1 : 0;
    if (dy < bestDy - 0.01 || (dy <= bestDy + 0.01 && dx < bestDx)) {
      best = i;
      bestDy = dy;
      bestDx = dx;
    }
  });
  return best;
}

export interface TextSelection {
  /** The selected glyphs, widened to whole words */
  start: number;
  end: number;
  text: string;
  /** One box per line */
  boxes: Box[];
}

/** The text from glyph a to glyph b (either order), widened to whole words at both ends. */
export function selectRange(glyphs: Glyph[], a: number, b: number): TextSelection | null {
  if (a < 0 || b < 0 || a >= glyphs.length || b >= glyphs.length) return null;
  let start = Math.min(a, b);
  let end = Math.max(a, b);
  // Letters, combining marks and digits: a selection ending in "MoS2" or "300" takes all of it
  const alnum = (i: number) => /[\p{L}\p{M}\p{N}]/u.test(glyphs[i]?.ch ?? '');
  const inWord = (i: number) => alnum(i) || (APOSTROPHE.test(glyphs[i]?.ch ?? '') && alnum(i - 1) && alnum(i + 1));
  if (inWord(start)) while (inWord(start - 1)) start--;
  if (inWord(end)) while (inWord(end + 1)) end++;
  const text = textOf(glyphs, start, end);
  if (!text) return null;

  return { start, end, text, boxes: rangeBoxes(glyphs, start, end) };
}

/** One box per line for glyphs start..end */
export function rangeBoxes(glyphs: Glyph[], start: number, end: number): Box[] {
  const boxes: Box[] = [];
  let line: Glyph[] = [];
  const flush = () => {
    const gs = line.filter((g) => g.ch !== ' ');
    line = [];
    if (!gs.length) return;
    const x = Math.min(...gs.map((g) => g.x0));
    const y = Math.min(...gs.map((g) => g.top));
    boxes.push({ x, y, w: Math.max(...gs.map((g) => g.x1)) - x, h: Math.max(...gs.map((g) => g.bottom)) - y });
  };
  for (let i = start; i <= end; i++) {
    if (glyphs[i].ch === '\n') flush();
    else line.push(glyphs[i]);
  }
  flush();
  return boxes;
}

/** Letters as they're compared in a search: ligatures taken apart, no capitals or accents */
const foldText = (s: string) => s.normalize('NFKD').replace(/\p{M}/gu, '').replace(/[ıİ]/g, 'i').replace(/[‐‑–—−]/g, '-').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').toLowerCase();

/**
 * Where a text stands on a page, as first and last glyph. Line breaks count as spaces, and a word
 * hyphenated at a line's end is found whole.
 */
export function findInGlyphs(glyphs: Glyph[], query: string): [number, number][] {
  const wanted = foldText(query).replace(/\s+/g, ' ').trim();
  if (!wanted) return [];
  let text = '';
  const at: number[] = [];
  for (let i = 0; i < glyphs.length; i++) {
    const ch = glyphs[i].ch;
    if (HYPHEN.test(ch) && glyphs[i + 1]?.ch === '\n' && isLetter(glyphs[i - 1]) && isLetter(glyphs[i + 2])) {
      i++;
      continue;
    }
    const folded = /\s/.test(ch) ? ' ' : foldText(ch);
    if (folded === ' ' && text.endsWith(' ')) continue;
    for (const c of folded) {
      text += c;
      for (let n = 0; n < c.length; n++) at.push(i);
    }
  }
  const out: [number, number][] = [];
  for (let i = text.indexOf(wanted); i >= 0; i = text.indexOf(wanted, i + wanted.length)) out.push([at[i], at[i + wanted.length - 1]]);
  return out;
}
