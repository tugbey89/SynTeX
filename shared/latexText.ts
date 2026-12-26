/**
 * Reading LaTeX source, shared by the server and the interface: which parts are comments or
 * verbatim, and where commands and their arguments are. Positions are always those of the original
 * text ("masked" text has blanks of the same length), so what is found can be cut out or replaced.
 */

export interface Span {
  from: number;
  to: number;
}

/** Environments whose content is taken letter by letter: a % or \section in them is plain text. */
const VERBATIM_ENVS = 'verbatim|verbatim\\*|Verbatim|BVerbatim|LVerbatim|lstlisting|minted|filecontents|filecontents\\*';
/** Commands whose first argument may hold a plain %, as in \url{https://a.org/b%20c} */
const LITERAL_ARG = /^\\(?:url|path|href|nolinkurl)\s*\{/;

export interface SourceParts {
  /** Comments: from the % to the end of the line (without the line break) */
  comments: Span[];
  /** Verbatim environments' content, \verb|…|, and comment environments */
  verbatim: Span[];
  /** Whole comment environments (\begin{comment} … \end{comment}) */
  commentEnvs: Span[];
}

export function sourceParts(text: string): SourceParts {
  const parts: SourceParts = { comments: [], verbatim: [], commentEnvs: [] };
  const env = new RegExp(`^\\\\begin\\{(${VERBATIM_ENVS}|comment)\\}`);
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === '%') {
      const nl = text.indexOf('\n', i);
      const to = nl < 0 ? text.length : nl;
      parts.comments.push({ from: i, to });
      i = to;
    } else if (c === '\\') {
      const ahead = text.slice(i, i + 40);
      const verb = /^\\(?:verb|lstinline)\*?([^a-zA-Z\s*{[])/.exec(ahead);
      if (verb) {
        const from = i + verb[0].length;
        const end = text.indexOf(verb[1], from);
        const nl = text.indexOf('\n', from);
        if (end >= 0 && (nl < 0 || end < nl)) {
          parts.verbatim.push({ from, to: end });
          i = end + 1;
          continue;
        }
      }
      const open = env.exec(ahead);
      if (open) {
        const close = `\\end{${open[1]}}`;
        const from = i + open[0].length;
        const end = text.indexOf(close, from);
        const to = end < 0 ? text.length : end;
        parts.verbatim.push({ from, to });
        if (open[1] === 'comment') parts.commentEnvs.push({ from: i, to: end < 0 ? to : end + close.length });
        i = to;
        continue;
      }
      const literal = LITERAL_ARG.exec(ahead);
      if (literal) {
        const end = argEnd(text, i + literal[0].length - 1);
        // On one line only: an argument that isn't closed there is a mistake, not a long address
        if (end !== null && !text.slice(i, end).includes('\n')) {
          i = end;
          continue;
        }
      }
      i += 2; // \% and \\ hide the next character
    } else i++;
  }
  return parts;
}

/** The end (after the closing brace) of the group opened at `open`, a % in it being a letter. */
function argEnd(text: string, open: number): number | null {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '\\') i++;
    else if (text[i] === '{') depth++;
    else if (text[i] === '}' && --depth === 0) return i + 1;
  }
  return null;
}

const blank = (s: string) => s.replace(/[^\n]/g, ' ');

/** The text with the spans blanked out; same length and line breaks. */
export function blankSpans(text: string, spans: Span[]): string {
  let out = '';
  let at = 0;
  for (const s of [...spans].sort((a, b) => a.from - b.from)) {
    if (s.to <= at) continue;
    const from = Math.max(at, s.from);
    out += text.slice(at, from) + blank(text.slice(from, s.to));
    at = s.to;
  }
  return out + text.slice(at);
}

/** Comments and verbatim text blanked out: what LaTeX reads as commands and words. */
export function maskSource(text: string): string {
  const p = sourceParts(text);
  return blankSpans(text, [...p.comments, ...p.verbatim]);
}

/**
 * The text without its comments. A line that held only a comment goes; after text the % itself
 * stays, since it also hides the line break. Verbatim text is left as it is.
 */
export function stripComments(text: string): string {
  const p = sourceParts(text);
  let out = '';
  let at = 0;
  const cuts = [...p.comments.map((s) => ({ ...s, env: false })), ...p.commentEnvs.map((s) => ({ ...s, env: true }))].sort((a, b) => a.from - b.from);
  for (const c of cuts) {
    if (c.from < at) continue;
    const lineStart = text.lastIndexOf('\n', c.from - 1) + 1;
    const own = !text.slice(Math.max(lineStart, at), c.from).trim() && lineStart >= at;
    const lineEnd = text.indexOf('\n', c.to);
    const alone = own && (lineEnd < 0 || !text.slice(c.to, lineEnd).trim());
    if (alone) {
      out += text.slice(at, lineStart);
      at = lineEnd < 0 ? text.length : lineEnd + 1;
    } else {
      out += text.slice(at, c.from) + (c.env ? '' : '%');
      at = c.to;
    }
  }
  return out + text.slice(at);
}

/** The group opened at text[at] ('{' or '['), balanced; null when it isn't one or isn't closed. */
export function groupAt(text: string, at: number): { from: number; to: number; end: number; body: string } | null {
  const open = text[at];
  const close = open === '{' ? '}' : open === '[' ? ']' : null;
  if (!close) return null;
  let depth = 0;
  let braces = 0;
  for (let i = at; i < text.length; i++) {
    const c = text[i];
    if (c === '\\') i++;
    else if (open === '[' && c === '{') braces++;
    else if (open === '[' && c === '}') {
      if (--braces < 0) return null;
    } else if (braces) continue;
    else if (c === open) depth++;
    else if (c === close && --depth === 0) return { from: at + 1, to: i, end: i + 1, body: text.slice(at + 1, i) };
  }
  return null;
}

export const skipSpace = (text: string, i: number): number => {
  while (i < text.length && /\s/.test(text[i])) i++;
  return i;
};

export interface Command {
  name: string;
  /** The backslash */
  from: number;
  /** After the last argument taken */
  end: number;
  /** Optional arguments, in order */
  opts: string[];
  /** Braced arguments, in order, with their places */
  args: { from: number; to: number; body: string }[];
}

/** \name*[…]{…}{…}: the commands called one of `names` (or matching it), with up to `maxArgs` braced arguments. */
export function commands(masked: string, names: string[] | RegExp, maxArgs = 1): Command[] {
  const out: Command[] = [];
  const is = names instanceof RegExp ? (n: string) => names.test(n) : (n: string) => names.includes(n);
  for (let i = masked.indexOf('\\'); i >= 0; i = masked.indexOf('\\', i)) {
    const m = /^\\([a-zA-Z@]+)\*?/.exec(masked.slice(i, i + 60));
    if (!m) {
      i += 2;
      continue;
    }
    if (!is(m[1])) {
      i += m[0].length;
      continue;
    }
    const cmd: Command = { name: m[1], from: i, end: i + m[0].length, opts: [], args: [] };
    for (;;) {
      const g = groupAt(masked, skipSpace(masked, cmd.end));
      if (!g || (masked[g.from - 1] === '{' && cmd.args.length >= maxArgs)) break;
      if (masked[g.from - 1] === '[') {
        if (cmd.args.length) break;
        cmd.opts.push(g.body);
      } else cmd.args.push({ from: g.from, to: g.to, body: g.body });
      cmd.end = g.end;
    }
    out.push(cmd);
    i += m[0].length; // arguments may hold further commands
  }
  return out;
}

/** 1-based line of a position */
export function lineAt(text: string, pos: number): number {
  let n = 1;
  for (let i = text.indexOf('\n'); i >= 0 && i < pos; i = text.indexOf('\n', i + 1)) n++;
  return n;
}

export const CITE_NAME = /^(?:[a-zA-Z]*cite[a-zA-Z]*)$/;
/** Commands with "cite" in the name that don't take citation keys */
const NOT_CITES = new Set([
  'citestyle', 'setcitestyle', 'citeprenote', 'citepostnote', 'defcitealias', 'citenamefont', 'bibcite', 'DeclareCiteCommand',
  'citetext', 'citepunct', 'citeleft', 'citeright', 'citemid', 'citecolor', 'citenumfont',
]);

export interface Use {
  key: string;
  from: number;
  /** \nocite: in the list, but not in the text */
  silent: boolean;
}

/** A citation command in the text and the keys it cites (\nocite's are marked silent). */
export interface CiteCommand {
  name: string;
  from: number;
  end: number;
  uses: Use[];
}

export function citeCommands(masked: string): CiteCommand[] {
  const out: CiteCommand[] = [];
  for (const c of commands(masked, CITE_NAME, 12)) {
    if (NOT_CITES.has(c.name) || !c.args[0]) continue;
    // Multi-cite commands (\cites, \parencites, \textcites…) take several {key} groups; single-cite only takes the first.
    const args = /cites$/i.test(c.name) ? c.args : [c.args[0]];
    out.push({ name: c.name, from: c.from, end: args.at(-1)!.to + 1, uses: args.flatMap((arg) => keysIn(arg, c.name === 'nocite')) });
  }
  return out;
}

/** The citation keys used in a text (\cite, \citep, \nocite, \cites …), in order. "*" is \nocite{*}. */
export const citations = (masked: string): Use[] => citeCommands(masked).flatMap((c) => c.uses);

const REF_NAMES = ['ref', 'eqref', 'autoref', 'cref', 'Cref', 'pageref', 'nameref', 'vref', 'labelcref'];

/** The labels a text refers to */
export function references(masked: string): Use[] {
  return commands(masked, REF_NAMES).flatMap((c) => (c.args[0] ? keysIn(c.args[0], false) : []));
}

export function labels(masked: string): Use[] {
  return commands(masked, ['label']).flatMap((c) => (c.args[0]?.body.trim() ? [{ key: c.args[0].body.trim(), from: c.args[0].from, silent: false }] : []));
}

function keysIn(arg: { from: number; body: string }, silent: boolean): Use[] {
  const out: Use[] = [];
  let at = arg.from;
  for (const part of arg.body.split(',')) {
    const key = part.trim();
    // #1: a macro's own parameter
    if (key && !key.includes('#')) out.push({ key, from: at + part.indexOf(key), silent });
    at += part.length + 1;
  }
  return out;
}

/** \documentclass outside a comment: a file that compiles on its own */
export const isDocument = (text: string) => /\\documentclass\b/.test(text) && /\\documentclass\b/.test(maskSource(text));

/** A row of a tabular: its cells as written (rules such as \hline before the first cell are part of it) */
export interface TableRow {
  cells: string[];
  /** \\ with its options; empty after the last row */
  end: string;
  source: string;
}

export function tableRows(s: string): TableRow[] {
  const rows: TableRow[] = [];
  let cells: string[] = [];
  let from = 0;
  let start = 0;
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '{') depth++;
    else if (c === '}') {
      if (depth > 0) depth--;
    } else if (c === '&' && !depth) {
      cells.push(s.slice(from, i));
      from = i + 1;
    } else if (c === '\\') {
      const end = !depth && /^(?:\\\\\*?(?:\[[^\]]*\])?|\\tabularnewline)/.exec(s.slice(i, i + 40));
      if (end) {
        cells.push(s.slice(from, i));
        rows.push({ cells, end: end[0], source: s.slice(start, i + end[0].length) });
        cells = [];
        i += end[0].length - 1;
        from = start = i + 1;
      } else i++;
    }
  }
  if (from < s.length || cells.length) rows.push({ cells: [...cells, s.slice(from)], end: '', source: s.slice(start) });
  return rows;
}
