/** Counting a paper's words, shared by the server (journal limits) and the interface (word counter). */
import { maskSource } from './latexText.ts';
import { flatten } from './project.ts';

// Comments and verbatim blocks are "masked" with spaces of the same length, so positions found in
// the masked text are also valid in the original.

export function maskComments(s: string): string {
  return maskSource(s);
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
    // \\cite is a line break followed by "cite", not a command.
    let bs = 0;
    for (let k = m.index - 1; k >= 0 && masked[k] === '\\'; k--) bs++;
    if (bs % 2 === 1) continue;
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

/** Replaces a list of non-overlapping/arbitrary spans with a single space in O(N). */
function removeSpansWithSpace(text: string, spans: { start: number; end: number }[]): string {
  if (!spans.length) return text;
  const sorted = [...spans].sort((a, b) => a.start - b.start);
  const parts: string[] = [];
  let at = 0;
  for (const s of sorted) {
    if (s.end <= at) continue;
    if (s.start > at) parts.push(text.slice(at, s.start));
    parts.push(' ');
    at = Math.max(at, s.end);
  }
  if (at < text.length) parts.push(text.slice(at));
  return parts.join('');
}

/** Approximate word count of LaTeX text. */
export function wordStats(tex: string): WordStats {
  let t = maskComments(tex);
  let displayRows = 0;
  const displaySpans: { start: number; end: number }[] = [];
  for (const env of DISPLAY_ENVS) {
    for (const e of findEnvs(t, env)) {
      displayRows += (e.inner.match(/\\\\/g)?.length ?? 0) + 1;
      displaySpans.push(e);
    }
  }
  t = removeSpansWithSpace(t, displaySpans);
  t = t.replace(/\\\[[\s\S]*?\\\]|(?<!\\)(?:\\\\)*\$\$[\s\S]*?(?<!\\)\$\$/g, () => {
    displayRows++;
    return ' ';
  });

  let captions = 0;
  let figures = 0;
  let tables = 0;
  let tableRows = 0;
  const floatSpans: { start: number; end: number }[] = [];
  for (const env of ['figure', 'figure*', 'table', 'table*']) {
    for (const e of findEnvs(t, env)) {
      if (env.startsWith('figure')) figures++;
      else {
        tables++;
        tableRows += e.inner.match(/\\\\/g)?.length ?? 0;
      }
      for (const c of findCommands(e.inner, ['caption'])) captions += countPlain(c.arg);
      floatSpans.push(e);
    }
  }
  t = removeSpansWithSpace(t, floatSpans);
  return { text: countPlain(t), captions, displayRows, figures, tables, tableRows };
}

function countPlain(s: string): number {
  // Replace inline math ($...$ and \(...\)) while ignoring escaped \$ currency signs.
  let t = s
    .replace(/(?<!\\)(?:\\\\)*\$(?:\\.|[^$\\])*\$/g, ' x ')
    .replace(/\\\([\s\S]*?\\\)/g, ' x ');
  t = removeSpansWithSpace(t, findCommands(t, DROP_ARG_CMDS));
  t = t
    .replace(/\\(begin|end)\{[^}]*\}/g, ' ')
    .replace(/\\[A-Za-z]+\*?(\[[^\]]*\])?/g, ' ')
    .replace(/[{}~]/g, ' ');
  return t.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
}

export interface SectionWords {
  title: string;
  /** 1: \section, 2: \subsection, 0: \chapter or \part */
  level: number;
  words: number;
}

export interface DocumentWords {
  /** Text between \begin{document} and the references, without the abstract and captions */
  text: number;
  abstract: number;
  captions: number;
  sections: SectionWords[];
}

/** Words of the whole document, with the files it brings in; null when there's no main file. */
export function countDocument(main: string, read: (path: string) => string | null | undefined): DocumentWords | null {
  if (read(main) == null) return null;
  const all = maskComments(flatten(main, read).text);
  const begin = all.indexOf('\\begin{document}');
  const end = begin < 0 ? -1 : all.indexOf('\\end{document}', begin + 16);
  let body = begin < 0 ? all : all.slice(begin + 16, end < 0 ? undefined : end);
  const preamble = begin < 0 ? '' : all.slice(0, begin);
  const cut = (spans: { start: number; end: number }[]) => {
    body = removeSpansWithSpace(body, spans);
  };
  let abstract = 0;
  const envs = findEnvs(body, 'abstract');
  for (const e of envs) abstract += wordStats(e.inner).text;
  cut(envs);
  for (const c of findCommands(preamble, ['abstract'])) abstract += wordStats(c.arg).text;
  const cmds = findCommands(body, ['abstract']);
  for (const c of cmds) abstract += wordStats(c.arg).text;
  cut(cmds);
  cut(findEnvs(body, 'thebibliography'));
  cut(findCommands(body, ['title', 'author', 'affiliation', 'affil', 'address', 'email', 'date', 'keywords']));
  const heads = findCommands(body, ['part', 'chapter', 'section', 'subsection']);
  const LEVEL: Record<string, number> = { part: 0, chapter: 0, section: 1, subsection: 2 };
  const total = wordStats(body);
  const sections = heads.map((h, i) => ({
    title: h.arg.replace(/\\[A-Za-z]+\*?|[{}$]/g, ' ').replace(/~/g, ' ').replace(/\s+/g, ' ').trim(),
    level: LEVEL[h.name],
    words: wordStats(body.slice(h.start, heads[i + 1]?.start ?? body.length)).text,
  }));
  return { text: total.text, abstract, captions: total.captions, sections };
}
