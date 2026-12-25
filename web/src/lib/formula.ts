/**
 * Formula editor: reading a formula from the source (its delimiters, label and body) and writing
 * it back in the chosen form. Pure functions, so they're easy to check.
 */
export type FormulaMode = 'inline' | 'display' | 'equation' | 'align' | 'keep';

export interface FormulaStart {
  body: string;
  mode: FormulaMode;
  label: string;
  /** The delimiters it was written with, reused while its form doesn't change */
  open?: string;
  close?: string;
  env?: string;
}

export const SLOT = '\\square';

/** Removes blank lines at both ends and the indentation every line shares. */
export function dedent(text: string): string {
  const lines = text.replace(/^\s*\n/, '').replace(/\n\s*$/, '').split('\n');
  const widths = lines.filter((l) => l.trim()).map((l) => /^\s*/.exec(l)![0].length);
  if (!widths.length) return '';
  const n = Math.min(...widths);
  return lines.map((l) => l.slice(Math.min(n, /^\s*/.exec(l)![0].length))).join('\n').trimEnd();
}

const indent = (body: string) => body.split('\n').map((l) => (l.trim() ? `  ${l}` : l)).join('\n');

/** The form a written formula is in, for the editor to start from. */
export function parseFormula(m: { open: string; close: string; body: string; env?: string }): FormulaStart {
  const base = { open: m.open, close: m.close, env: m.env, label: '' };
  if (!m.env) {
    const inline = m.open === '$' || m.open === '\\(';
    return { ...base, mode: inline ? 'inline' : 'display', body: inline ? m.body.trim() : dedent(m.body) };
  }
  let body = dedent(m.body);
  if (m.env === 'equation') {
    // One label: shown in its own field (and written back right after \begin{equation})
    const labels = [...body.matchAll(/\\label\{([^}]*)\}/g)];
    if (labels.length === 1) {
      // Only remove the trailing newline when \label{...} occupies the whole line.
      body = dedent(body.replace(/^[ \t]*\\label\{[^}]*\}[ \t]*(?:\n|$)/m, '').replace(/[ \t]*\\label\{[^}]*\}[ \t]*/, ''));
      return { ...base, mode: 'equation', body, label: labels[0][1] };
    }
    return { ...base, mode: 'equation', body };
  }
  if (m.env === 'equation*' || m.env === 'displaymath') return { ...base, mode: 'display', body };
  if (m.env === 'align' || m.env === 'align*') return { ...base, mode: 'align', body };
  return { ...base, mode: 'keep', body };
}

/** The formula as it goes into the document. */
export function buildFormula(body: string, mode: FormulaMode, label: string, start?: FormulaStart): string {
  const b = body.trim() ? dedent(body) : '';
  const same = start?.open && start.mode === mode;
  const lab = label.trim() ? `\\label{${label.trim()}}` : '';
  switch (mode) {
    case 'inline': {
      const one = b.replace(/\s*\n\s*/g, ' ');
      return same ? `${start!.open}${one}${start!.close}` : `$${one}$`;
    }
    case 'equation':
      return same ? `${start!.open}${lab}\n${indent(b)}\n${start!.close}` : `\\begin{equation}${lab}\n${indent(b)}\n\\end{equation}`;
    case 'display':
      return same ? `${start!.open}\n${indent(b)}\n${start!.close}` : `\\[\n${indent(b)}\n\\]`;
    case 'align':
      return same ? `${start!.open}\n${indent(b)}\n${start!.close}` : `\\begin{align}\n${indent(b)}\n\\end{align}`;
    case 'keep':
      return `${start?.open ?? '\\['}\n${indent(b)}\n${start?.close ?? '\\]'}`;
  }
}

/** Unnumbered stand-ins KaTeX knows, for previewing environments (KaTeX supports alignat* directly) */
const STANDIN: Record<string, string> = { multline: 'gather', flalign: 'align', eqnarray: 'align' };

/** What the preview renders (KaTeX), and whether as a display formula. */
export function previewTex(body: string, mode: FormulaMode, env?: string): { tex: string; display: boolean } {
  const b = body.replace(/\\label\{[^}]*\}/g, '');
  if (mode === 'inline') return { tex: b, display: false };
  if (mode === 'align') return { tex: `\\begin{align*}${b}\\end{align*}`, display: true };
  if (mode === 'keep' && env) {
    const name = STANDIN[env.replace(/\*$/, '')] ?? env.replace(/\*$/, '');
    return { tex: `\\begin{${name}*}${b}\\end{${name}*}`, display: true };
  }
  return { tex: b, display: true };
}

/** Where the next (or previous) empty slot is, wrapping around; null when there's none. */
export function nextSlot(text: string, from: number, back = false): number | null {
  if (!text.includes(SLOT)) return null;
  if (back) {
    const i = from > 0 ? text.lastIndexOf(SLOT, from - 1) : -1;
    return i >= 0 ? i : text.lastIndexOf(SLOT);
  }
  const i = text.indexOf(SLOT, from);
  return i >= 0 ? i : text.indexOf(SLOT);
}
