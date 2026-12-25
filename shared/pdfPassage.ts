/** A passage selected in the compiled PDF, as an AI is told about it. */

export interface PdfPassage {
  text: string;
  /** From 1 */
  page: number;
  /** For a single word: the sentence it's in */
  sentence?: string;
  /** The LaTeX that produced it, as far as SyncTeX tells */
  source?: { file: string; fromLine: number; toLine: number; text: string };
}

const MAX_TEXT = 40_000;
const MAX_SOURCE = 8000;
/** How far a paragraph is followed from the lines SyncTeX gives */
const MAX_LINES = 40;

/**
 * The paragraph(s) around some lines (from 1), up to empty lines. SyncTeX often names only a
 * paragraph's last line, and never the exact words.
 */
export function paragraphAround(text: string, fromLine: number, toLine: number): { fromLine: number; toLine: number; text: string } | null {
  const lines = text.split('\n');
  const clamp = (n: number) => Math.min(Math.max(Math.trunc(Number.isFinite(n) ? n : 1), 1), lines.length);
  const a = clamp(fromLine);
  const b = clamp(toLine);
  let from = Math.min(a, b);
  let to = Math.max(a, b);
  const blank = (n: number) => !lines[n - 1]!.trim();
  // A paragraph can be reported at the empty line that ends it
  while (from > 1 && blank(from)) from--;
  for (let i = 0; i < MAX_LINES && from > 1 && !blank(from - 1); i++) from--;
  for (let i = 0; i < MAX_LINES && to < lines.length && !blank(to) && !blank(to + 1); i++) to++;
  while (to > from && blank(to)) to--;
  const part = lines.slice(from - 1, to).join('\n').trimEnd();
  return part.trim() ? { fromLine: from, toLine: to, text: part } : null;
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max)}\n[… cut]` : s);
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

/** The passage in words for a prompt; empty when there's none. The parts come from the page, so nothing is taken for granted. */
export function describePassage(p: PdfPassage | null | undefined): string {
  const text = str(p?.text).trim();
  if (!p || !text) return '';
  const parts = [
    `Selected in the compiled PDF, page ${Number(p.page) || 1} (as printed: formulas and symbols may be garbled):\n<<<\n${cut(text, MAX_TEXT)}\n>>>`,
  ];
  const sentence = str(p.sentence).trim();
  if (sentence && sentence !== text) parts.push(`It stands in this sentence:\n<<<\n${cut(sentence, MAX_SOURCE)}\n>>>`);
  const source = str(p.source?.text);
  if (p.source && source.trim()) {
    parts.push(
      `The LaTeX around it, where the formulas can be read (${oneLine(str(p.source.file))}, about lines ${Number(p.source.fromLine) || 1}–${Number(p.source.toLine) || 1}):\n<<<\n${cut(source, MAX_SOURCE)}\n>>>`,
    );
  }
  return parts.join('\n');
}
