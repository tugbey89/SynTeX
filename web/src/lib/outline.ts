/**
 * The document's headings (\part … \subparagraph), in reading order, following \input, \include,
 * \subfile and \import into other project files.
 */

export interface OutlineItem {
  /** 0 = \part, 1 = \chapter, 2 = \section, … 6 = \subparagraph */
  level: number;
  title: string;
  /** Project path of the file the heading is in */
  file: string;
  /** 1-based line */
  line: number;
  starred: boolean;
}

const LEVELS: Record<string, number> = {
  part: 0,
  chapter: 1,
  section: 2,
  subsection: 3,
  subsubsection: 4,
  paragraph: 5,
  subparagraph: 6,
};

const COMMAND =
  /\\(part|chapter|section|subsection|subsubsection|paragraph|subparagraph|input|include|subfile|import|subimport|inputfrom|subinputfrom|includefrom|subincludefrom)\b(\*?)/g;

/**
 * Text that ends right where a definition or styling command names its target: in
 * \renewcommand\section{…}, \titleformat\section{…} or \let\old\section the group that follows is
 * code, not a heading's title.
 */
const DEFINES =
  /\\(?:(?:re|provide)?newcommand|(?:New|Renew|Provide|Declare)(?:Expandable)?DocumentCommand|DeclareRobustCommand|[gex]?def|let|titleformat|titlespacing|(?:pre|app)tocmd|patchcmd)\*?\s*\{?\s*$|\\let\s*\\[a-zA-Z@]+\s*=?\s*$/;

/** The line without its comment (an unescaped %), same length so offsets stay valid. */
function stripComment(line: string): string {
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '\\') {
      i++;
      continue;
    }
    if (line[i] === '%') return line.slice(0, i) + ' '.repeat(line.length - i);
  }
  return line;
}

/** A group opened at text[at] ('{' or '['), balanced; null when it isn't closed. */
function group(text: string, at: number, open: string, close: string): { body: string; end: number } | null {
  if (text[at] !== open) return null;
  let depth = 0;
  for (let i = at; i < text.length; i++) {
    const c = text[i];
    if (c === '\\') {
      i++;
      continue;
    }
    if (c === open) depth++;
    else if (c === close && --depth === 0) return { body: text.slice(at + 1, i), end: i + 1 };
  }
  return null;
}

function skipSpace(text: string, i: number): number {
  while (i < text.length && /\s/.test(text[i])) i++;
  return i;
}

/** Accent commands (\"o, \c{s}, \u{g}…) as Unicode combining marks */
const ACCENTS: Record<string, string> = {
  '`': '\u0300', "'": '\u0301', '^': '\u0302', '~': '\u0303', '=': '\u0304', '.': '\u0307', '"': '\u0308',
  u: '\u0306', v: '\u030C', H: '\u030B', r: '\u030A', c: '\u0327', k: '\u0328', d: '\u0323', b: '\u0331',
};
/** Letters written as commands */
const LETTERS: Record<string, string> = {
  i: 'ı', j: 'ȷ', ss: 'ß', o: 'ø', O: 'Ø', ae: 'æ', AE: 'Æ', oe: 'œ', OE: 'Œ', aa: 'å', AA: 'Å', l: 'ł', L: 'Ł',
};

/** \c{s} → ş, \i → ı, \"{\i} → ï… */
function decodeAccents(s: string): string {
  return s
    .replace(/\\(ss|ae|AE|oe|OE|aa|AA|[ijoOlL])(?![a-zA-Z])\s?/g, (_, l: string) => LETTERS[l])
    .replace(/\\([`'^~=."]|[uvHrckdb](?![a-zA-Z]))\s*(\{([^{}]*)\}|[a-zA-Zıȷ])/g, (_, a: string, arg: string, inner?: string) => {
      const base = inner ?? arg;
      if (!base) return '';
      // \"{\i} is ï: the dotless i only carries the accent.
      const first = base[0] === 'ı' ? 'i' : base[0] === 'ȷ' ? 'j' : base[0];
      return first + ACCENTS[a] + base.slice(1);
    })
    .normalize('NFC');
}

/** A heading's title as plain text: markup dropped, the words kept. */
export function plainTitle(tex: string): string {
  let s = decodeAccents(tex)
    .replace(/\\ /g, ' ')
    .replace(/\\(label|index|footnote|cite\w*|ref|eqref|vspace|hspace|thanks)\*?(\[[^\]]*\])?\{[^{}]*\}/g, '')
    .replace(/\\(\\|newline|linebreak)(\[[^\]]*\])?/g, ' ')
    .replace(/~/g, ' ')
    .replace(/\\([&%$#_{}])/g, '$1')
    .replace(/---?/g, (m) => (m.length === 3 ? '—' : '–'))
    .replace(/``|''/g, '"');
  // Formatting commands: keep their argument (repeated for nesting).
  for (let i = 0; i < 4; i++) s = s.replace(/\\[a-zA-Z@]+\*?\s*\{([^{}]*)\}/g, '$1');
  s = s.replace(/\\[a-zA-Z@]+\*?/g, '').replace(/[{}]/g, '');
  return s.replace(/\s+/g, ' ').trim();
}

function dirOf(path: string): string {
  const i = path.lastIndexOf('/');
  return i < 0 ? '' : path.slice(0, i + 1);
}

function normalize(path: string): string {
  const out: string[] = [];
  for (const part of path.replace(/\\/g, '/').split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return out.join('/');
}

/** The project file an \input-like command names, tried relative to the main file and then to the including file. */
function resolve(name: string, bases: string[], has: (path: string) => boolean): string | null {
  const n = name.trim().replace(/^"|"$/g, '');
  if (!n) return null;
  for (const base of bases) {
    const p = normalize(base + n);
    if (has(p + '.tex')) return p + '.tex';
    if (has(p)) return p;
  }
  return null;
}

/**
 * Headings of `main` and the files it brings in. `read` gives a file's current text (null when it
 * isn't a loaded text file).
 */
export function buildOutline(main: string, read: (path: string) => string | null | undefined): OutlineItem[] {
  const items: OutlineItem[] = [];
  const has = (p: string) => read(p) != null;
  const mainDir = dirOf(main);
  const visiting = new Set<string>();

  const walk = (file: string, dir: string, depth: number) => {
    const text = read(file);
    if (text == null || visiting.has(file) || depth > 20) return;
    visiting.add(file);
    const lines = text.split('\n');
    const clean = lines.map(stripComment).join('\n');
    const lineStarts: number[] = [0];
    for (let i = 0; i < clean.length; i++) if (clean[i] === '\n') lineStarts.push(i + 1);
    const lineAt = (offset: number) => {
      let lo = 0;
      let hi = lineStarts.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (lineStarts[mid] <= offset) lo = mid;
        else hi = mid - 1;
      }
      return lo + 1;
    };

    // Use a per-call RegExp so recursive walk() calls never clobber the parent's lastIndex.
    const re = new RegExp(COMMAND.source, 'g');
    let m: RegExpExecArray | null;
    while ((m = re.exec(clean))) {
      // \\section is a line break followed by "section", not a command.
      let backslashes = 0;
      for (let i = m.index - 1; i >= 0 && clean[i] === '\\'; i--) backslashes++;
      if (backslashes % 2) continue;
      const cmd = m[1];
      let i = skipSpace(clean, m.index + m[0].length);
      if (cmd in LEVELS) {
        if (DEFINES.test(clean.slice(Math.max(0, m.index - 100), m.index))) continue;
        let short: string | null = null;
        const opt = group(clean, i, '[', ']');
        if (opt) {
          short = opt.body;
          i = skipSpace(clean, opt.end);
        }
        const arg = group(clean, i, '{', '}');
        if (!arg) continue;
        // \newcommand{\mysection}[1]{\section{#1}}: a macro's body, the title is its parameter.
        if (/(^|[^\\])#\d/.test(arg.body)) continue;
        const title = plainTitle(arg.body) || (short ? plainTitle(short) : '');
        items.push({ level: LEVELS[cmd], title: title || '(untitled)', file, line: lineAt(m.index), starred: m[2] === '*' });
        re.lastIndex = arg.end;
        continue;
      }
      // \import{dir}{file} and relatives take a folder first.
      let folder = '';
      if (/import|from/.test(cmd)) {
        const d = group(clean, i, '{', '}');
        if (!d) continue;
        folder = d.body.trim();
        if (folder && !folder.endsWith('/')) folder += '/';
        i = skipSpace(clean, d.end);
      }
      const arg = group(clean, i, '{', '}');
      // \input without braces (\input chapter1) is plain TeX syntax.
      const name = arg ? arg.body : /^[^\s\\{}%]+/.exec(clean.slice(i))?.[0];
      if (!name) continue;
      const relative = cmd.startsWith('sub');
      const base = relative ? dir + folder : folder.startsWith('/') ? folder.slice(1) : mainDir + folder;
      const target = resolve(name, folder ? [base] : [mainDir, dir], has);
      if (target) walk(target, dirOf(target), depth + 1);
      re.lastIndex = arg ? arg.end : i + name.length;
    }
    visiting.delete(file);
  };

  walk(main, mainDir, 0);
  return items;
}
