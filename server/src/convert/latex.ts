/**
 * Small helpers that work on LaTeX text while preserving positions.
 * Comments are "masked" with spaces of the same length, so positions found in the
 * masked text are also valid in the original.
 */

export function maskComments(s: string): string {
  return s.replace(/(^|[^\\])(%.*)$/gm, (_m, pre: string, c: string) => pre + ' '.repeat(c.length));
}

/** If text[open] is '{', returns the position after the matching '}'. */
export function groupEnd(text: string, open: number, openCh = '{', closeCh = '}'): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (c === '\\') {
      i++;
      continue;
    }
    if (c === openCh) depth++;
    else if (c === closeCh) {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return text.length;
}

export interface Cmd {
  name: string;
  start: number;
  end: number;
  opt?: string;
  arg: string;
}

/**
 * Finds commands of the form `\name[opt]{arg}` in masked text.
 * Commands without a required argument (e.g. \maketitle) need a separate search.
 */
export function findCommands(masked: string, names: string[], from = 0, to = masked.length): Cmd[] {
  const out: Cmd[] = [];
  const re = /\\([A-Za-z]+)\*?/g;
  re.lastIndex = from;
  let m: RegExpExecArray | null;
  while ((m = re.exec(masked)) && m.index < to) {
    if (!names.includes(m[1])) continue;
    let p = re.lastIndex;
    while (/\s/.test(masked[p] ?? '')) p++;
    let opt: string | undefined;
    if (masked[p] === '[') {
      const e = groupEnd(masked, p, '[', ']');
      opt = masked.slice(p + 1, e - 1);
      p = e;
      while (/\s/.test(masked[p] ?? '')) p++;
    }
    if (masked[p] !== '{') continue;
    const e = groupEnd(masked, p);
    out.push({ name: m[1], start: m.index, end: e, opt, arg: masked.slice(p + 1, e - 1) });
    re.lastIndex = e;
  }
  return out;
}

export interface Env {
  start: number;
  end: number;
  innerStart: number;
  innerEnd: number;
  inner: string;
}

export function findEnvs(masked: string, name: string, from = 0, to = masked.length): Env[] {
  const out: Env[] = [];
  const open = `\\begin{${name}}`;
  const close = `\\end{${name}}`;
  let i = masked.indexOf(open, from);
  while (i >= 0 && i < to) {
    const j = masked.indexOf(close, i + open.length);
    if (j < 0) break;
    out.push({
      start: i,
      end: j + close.length,
      innerStart: i + open.length,
      innerEnd: j,
      inner: masked.slice(i + open.length, j),
    });
    i = masked.indexOf(open, j + close.length);
  }
  return out;
}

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

const DISPLAY_ENVS = ['equation', 'equation*', 'align', 'align*', 'gather', 'gather*', 'multline', 'multline*', 'eqnarray', 'eqnarray*', 'displaymath'];
const DROP_ARG_CMDS = ['cite', 'citep', 'citet', 'citealp', 'citeauthor', 'citeyear', 'ref', 'eqref', 'autoref', 'cref', 'Cref', 'pageref', 'label', 'includegraphics', 'url', 'input', 'include', 'bibliography', 'bibliographystyle', 'usepackage', 'hspace', 'vspace'];

export interface WordStats {
  /** Text words (including headings, excluding figure/table captions) */
  text: number;
  /** Words in figure and table captions */
  captions: number;
  /** Number of display equation lines */
  displayRows: number;
  figures: number;
  tables: number;
  /** Number of table rows (for APS table word equivalents) */
  tableRows: number;
}

/** Approximate word count of LaTeX text. */
export function wordStats(tex: string): WordStats {
  let t = maskComments(tex);
  let displayRows = 0;
  for (const env of DISPLAY_ENVS) {
    for (const e of findEnvs(t, env).reverse()) {
      displayRows += (e.inner.match(/\\\\/g)?.length ?? 0) + 1;
      t = t.slice(0, e.start) + ' ' + t.slice(e.end);
    }
  }
  t = t.replace(/\\\[[\s\S]*?\\\]|\$\$[\s\S]*?\$\$/g, () => {
    displayRows++;
    return ' ';
  });

  let captions = 0;
  let figures = 0;
  let tables = 0;
  let tableRows = 0;
  for (const env of ['figure', 'figure*', 'table', 'table*']) {
    for (const e of findEnvs(t, env).reverse()) {
      if (env.startsWith('figure')) figures++;
      else {
        tables++;
        tableRows += e.inner.match(/\\\\/g)?.length ?? 0;
      }
      for (const c of findCommands(e.inner, ['caption'])) captions += countPlain(c.arg);
      t = t.slice(0, e.start) + ' ' + t.slice(e.end);
    }
  }
  return { text: countPlain(t), captions, displayRows, figures, tables, tableRows };
}

function countPlain(s: string): number {
  let t = s.replace(/\$[^$]*\$/g, ' x ');
  for (const c of findCommands(t, DROP_ARG_CMDS).reverse()) t = t.slice(0, c.start) + ' ' + t.slice(c.end);
  t = t
    .replace(/\\(begin|end)\{[^}]*\}/g, ' ')
    .replace(/\\[A-Za-z]+\*?(\[[^\]]*\])?/g, ' ')
    .replace(/[{}~]/g, ' ');
  return t.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
}
