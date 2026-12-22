/**
 * Small helpers that work on LaTeX text while preserving positions.
 * Comments are "masked" with spaces of the same length, so positions found in the
 * masked text are also valid in the original.
 */

export * from '../../../shared/wordCount.ts';

/** Removes non-overlapping ranges from the text. */
export function removeSpans(text: string, spans: { start: number; end: number }[], offset = 0): string {
  const sorted = [...spans].sort((a, b) => a.start - b.start);
  let out = '';
  let pos = 0;
  for (const s of sorted) {
    const a = s.start - offset;
    const b = s.end - offset;
    if (b <= pos) continue;
    out += text.slice(pos, Math.max(pos, a));
    pos = Math.max(pos, b);
  }
  return out + text.slice(pos);
}

export function tidy(s: string): string {
  return s
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function oneLine(s: string): string {
  return s.replace(/\\\\(\[[^\]]*\])?/g, ' ').replace(/\s+/g, ' ').trim();
}
