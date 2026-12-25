/**
 * A LaTeX document that shows what changed between two versions of it: added text in blue, deleted
 * text in red and struck through (as latexdiff does, but without needing Perl). Everything outside
 * plain text is handled whole, so the result still compiles: formulas and tables aren't cut in the
 * middle, deleted citations and figures become short notes.
 */
import { matchSequences } from './diff.ts';
import { citations, commands, groupAt, maskSource, references, skipSpace, sourceParts, stripComments, tableRows, type TableRow } from './latexText.ts';

/** How much is shown; the caller goes down a level when a level's document doesn't compile. */
export type MarkLevel = 'full' | 'plain-deletions' | 'additions';

export interface MarkResult {
  tex: string;
  /** Words */
  added: number;
  deleted: number;
}

interface Atom {
  k: 'word' | 'sym' | 'space' | 'par' | 'math' | 'dmath' | 'cmd' | 'group' | 'env' | 'begin' | 'end' | 'struct' | 'raw';
  s: string;
  /** What's compared */
  key: string;
  name?: string;
}

const HEADINGS = new Set(['part', 'chapter', 'section', 'subsection', 'subsubsection', 'paragraph', 'subparagraph', 'title']);
/** Commands whose (last) argument is ordinary text */
const TEXT_CMDS = new Set(['textbf', 'textit', 'emph', 'textsc', 'texttt', 'textrm', 'textsf', 'textsl', 'textup', 'textmd', 'textnormal', 'underline', 'mbox', 'text', 'footnote', 'enquote', 'textcolor', 'keywords']);
const REF_CMDS = new Set(['ref', 'eqref', 'autoref', 'cref', 'Cref', 'pageref', 'nameref', 'vref', 'labelcref']);
/** Commands that print something within a line */
const INLINE_CMDS = new Set(['ce', 'SI', 'si', 'qty', 'unit', 'num', 'ang', 'SIrange', 'qtyrange', 'numrange', 'textsubscript', 'textsuperscript', 'url', 'href', 'LaTeX', 'TeX', 'ldots', 'dots', 'textdegree',
  'degree', 'textmu', 'AA', 'ensuremath', 'textasciitilde', 'textbackslash', 'textless', 'textgreater', 'textemdash', 'textendash', 'quad', 'qquad', 'today', 'slash', 'textalpha', 'textbeta', 'textgamma', 'S', 'P', 'copyright', 'textregistered', 'texttrademark', 'textquoteright', 'textquoteleft', 'doi', 'acs', 'xspace']);
/** Environments whose content is ordinary text with structure in it */
const OPEN_ENVS = new Set(['itemize', 'enumerate', 'description', 'abstract', 'quote', 'quotation', 'center', 'flushleft', 'flushright', 'acknowledgement', 'acknowledgements', 'acknowledgment', 'acknowledgments', 'suppinfo',
  'keyword', 'keywords', 'highlights', 'frontmatter', 'synopsis', 'widetext', 'theorem', 'lemma', 'proof', 'definition', 'corollary', 'proposition', 'remark', 'example', 'spacing', 'onehalfspace', 'doublespace', 'appendices', 'sloppypar', 'small', 'footnotesize', 'multicols']);
const LIST_ENVS = new Set(['itemize', 'enumerate', 'description', 'highlights']);
const MATH_ENVS = new Set(['equation', 'align', 'gather', 'multline', 'eqnarray', 'displaymath', 'math', 'flalign', 'alignat', 'dmath', 'subequations']);
const FLOATS = new Set(['figure', 'table', 'wrapfigure', 'wraptable', 'sidewaystable', 'sidewaysfigure', 'longtable', 'scheme', 'chart']);
const bareName = (n: string) => n.replace(/\*$/, '');

const ACCENT = String.raw`\\["'\x60^~=.](?:\{\\?[a-zA-Z]\}|\\[ij](?![a-zA-Z])|[a-zA-Z])|\\[cuvHkrdb]\{\\?[a-zA-Z]\}|\\(?:i|j|ss|o|O|ae|AE|oe|OE|aa|AA|l|L)(?:\{\}|(?![a-zA-Z]))`;
const WORD = new RegExp(String.raw`(?:[\p{L}\p{N}\p{M}]|${ACCENT})+(?:['’](?:[\p{L}\p{M}]|${ACCENT})+)*`, 'uy');

/** Comments out, and the line breaks they hide */
function withoutComments(text: string): string {
  const t = stripComments(text);
  let out = '';
  let at = 0;
  for (const c of sourceParts(t).comments) {
    out += t.slice(at, c.from);
    at = c.to;
    if (t[at] === '\n') at++;
    while (t[at] === ' ' || t[at] === '\t') at++;
  }
  return out + t.slice(at);
}

function atomize(text: string): Atom[] {
  const out: Atom[] = [];
  const push = (k: Atom['k'], s: string, name?: string) => out.push({ k, s, key: k === 'space' ? ' ' : k === 'par' ? '\n\n' : s.replace(/\s+/g, ' ').trim(), ...(name ? { name } : {}) });
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (/\s/.test(c)) {
      const e = skipSpace(text, i);
      const s = text.slice(i, e);
      push((s.match(/\n/g)?.length ?? 0) > 1 ? 'par' : 'space', s);
      i = e;
      continue;
    }
    WORD.lastIndex = i;
    const word = WORD.exec(text);
    if (word) {
      push('word', word[0]);
      i += word[0].length;
      continue;
    }
    if (c === '$') {
      const two = text[i + 1] === '$';
      let e = i + (two ? 2 : 1);
      while (e < text.length && text[e] !== '$') e += text[e] === '\\' ? 2 : 1;
      e = Math.min(text.length, e + (two ? 2 : 1));
      push(two ? 'dmath' : 'math', text.slice(i, e));
      i = e;
      continue;
    }
    if (c === '{') {
      const g = groupAt(text, i);
      push(g ? 'group' : 'raw', g ? text.slice(i, g.end) : c);
      i = g ? g.end : i + 1;
      continue;
    }
    if (c === '&' || c === '}') {
      push('struct', c);
      i++;
      continue;
    }
    if (c !== '\\') {
      push('sym', c);
      i++;
      continue;
    }
    const verb = /^\\(?:verb|lstinline)\*?([^a-zA-Z\s*{[])/.exec(text.slice(i, i + 20));
    if (verb) {
      const e = text.indexOf(verb[1], i + verb[0].length);
      const end = e < 0 ? text.length : e + 1;
      push('raw', text.slice(i, end));
      i = end;
      continue;
    }
    const name = /^\\([a-zA-Z@]+)(\*?)/.exec(text.slice(i, i + 60));
    if (!name) {
      const two = text.slice(i, i + 2);
      if (two === '\\(' || two === '\\[') {
        const e = text.indexOf(two === '\\(' ? '\\)' : '\\]', i);
        const end = e < 0 ? text.length : e + 2;
        push(two === '\\(' ? 'math' : 'dmath', text.slice(i, end));
        i = end;
      } else if (two === '\\\\') {
        const m = /^\\\\\*?(?:\s*\[[^\]]*\])?/.exec(text.slice(i, i + 60))!;
        push('struct', m[0]);
        i += m[0].length;
      } else {
        push('sym', two);
        i += two.length;
      }
      continue;
    }
    const cmd = name[1];
    let e = i + name[0].length;
    if (cmd === 'begin' || cmd === 'end') {
      const g = groupAt(text, skipSpace(text, e));
      if (g) {
        const env = g.body.trim();
        if (cmd === 'end') {
          push('end', text.slice(i, g.end), env);
          i = g.end;
          continue;
        }
        if (OPEN_ENVS.has(bareName(env))) {
          e = g.end;
          for (let a = groupAt(text, e); a; a = groupAt(text, e)) e = a.end;
          push('begin', text.slice(i, e), env);
          i = e;
          continue;
        }
        const end = envEnd(text, env, g.end);
        push('env', text.slice(i, end), env);
        i = end;
        continue;
      }
    }
    if (cmd === 'item') {
      const o = groupAt(text, skipSpace(text, e));
      if (o && text[o.from - 1] === '[') e = o.end;
      push('struct', text.slice(i, e), 'item');
      i = e;
      continue;
    }
    if (/^(?:def|gdef|edef|xdef|let|futurelet)$/.test(cmd)) {
      const m = /^\s*\\[a-zA-Z@]+[^{\\]*/.exec(text.slice(e, e + 200));
      if (m) {
        e += m[0].length;
        const g = groupAt(text, e);
        const token = /^\\[a-zA-Z@]+/.exec(text.slice(e, e + 60));
        e = g ? g.end : cmd === 'let' && token ? e + token[0].length : e;
      }
      push('struct', text.slice(i, e), cmd);
      i = e;
      continue;
    }
    const spaced = HEADINGS.has(cmd) || TEXT_CMDS.has(cmd) || REF_CMDS.has(cmd) || /cite/.test(cmd) || cmd === 'label' || cmd === 'caption';
    for (;;) {
      const at = spaced ? skipSpace(text, e) : e;
      const g = groupAt(text, at);
      if (!g) break;
      // \emph{a} {b}: a spaced second group isn't its argument
      if (at !== e && /\}$/.test(text.slice(i, e))) break;
      e = g.end;
    }
    push('cmd', text.slice(i, e), cmd);
    i = e;
  }
  return out;
}

function envEnd(text: string, env: string, from: number): number {
  const open = `\\begin{${env}}`;
  const close = `\\end{${env}}`;
  let depth = 1;
  let i = from;
  while (depth) {
    const c = text.indexOf(close, i);
    if (c < 0) return text.length;
    const o = text.indexOf(open, i);
    if (o >= 0 && o < c) {
      depth++;
      i = o + open.length;
    } else {
      depth--;
      i = c + close.length;
    }
  }
  return i;
}

// --- Comparing ---------------------------------------------------------------------

type Op<T> = { op: 'eq'; a: T; b: T } | { op: 'del'; a: T } | { op: 'ins'; b: T };

/** Longest common subsequence, by key (Myers O(ND)) */
function lcs<T extends { key: string }>(A: T[], B: T[]): Op<T>[] {
  const out: Op<T>[] = [];
  let i = 0;
  let j = 0;
  for (const [mi, mj] of matchSequences(A.map((x) => x.key), B.map((x) => x.key))) {
    while (i < mi) out.push({ op: 'del', a: A[i++] });
    while (j < mj) out.push({ op: 'ins', b: B[j++] });
    out.push({ op: 'eq', a: A[i++], b: B[j++] });
  }
  while (i < A.length) out.push({ op: 'del', a: A[i++] });
  while (j < B.length) out.push({ op: 'ins', b: B[j++] });
  return out;
}

/** A paragraph's text, or one piece of structure (a heading, an environment, \item …) */
interface Chunk {
  key: string;
  atoms: Atom[];
  text: boolean;
  /** The blank lines before it */
  lead: string;
  words: Map<string, number>;
  size: number;
}

const isBlock = (a: Atom) => a.k === 'env' || a.k === 'dmath' || a.k === 'begin' || a.k === 'end' || (a.k === 'struct' && a.name === 'item') || (a.k === 'cmd' && HEADINGS.has(a.name!));

/** Paragraphs and pieces of structure, and the blank space after the last one */
function chunks(atoms: Atom[]): { list: Chunk[]; tail: string } {
  const out: Chunk[] = [];
  let lead = '';
  const make = (list: Atom[], text: boolean) => {
    const words = new Map<string, number>();
    let size = 0;
    for (const a of list) {
      const found = a.k === 'word' ? [a.key] : a.k === 'space' || a.k === 'sym' ? [] : (a.key.match(/[\p{L}\p{N}]+/gu) ?? []);
      // "Method" and "Methods": a title is short, so its words count by how they start
      for (const w of a.k === 'cmd' && HEADINGS.has(a.name!) ? found.map((x) => x.slice(0, 5).toLowerCase()) : found) {
        words.set(w, (words.get(w) ?? 0) + 1);
        size++;
      }
    }
    out.push({ key: list.map((a) => a.key).join('').trim(), atoms: list, text, lead, words, size });
    lead = '';
  };
  let run: Atom[] = [];
  const flush = () => {
    if (run.some((a) => a.k !== 'space')) make(run, true);
    else lead += run.map((a) => a.s).join('');
    run = [];
  };
  for (const a of atoms) {
    if (a.k === 'par') {
      flush();
      lead += a.s;
    } else if (isBlock(a)) {
      flush();
      make([a], false);
    } else run.push(a);
  }
  flush();
  return { list: out, tail: lead };
}

/** How well two chunks go together: 0 not at all; the same text always beats a similar one */
function likeness(a: Chunk, b: Chunk): number {
  if (a.text !== b.text) return 0;
  if (a.key === b.key) return a.size ? 0.6 + 1.5 * Math.sqrt(a.size) : 0.2;
  if (!a.text) {
    const [x, y] = [a.atoms[0], b.atoms[0]];
    if (x.k !== y.k || x.name !== y.name || (x.k !== 'env' && x.k !== 'cmd' && x.k !== 'dmath')) return 0;
  }
  let common = 0;
  for (const [w, n] of a.words) common += Math.min(n, b.words.get(w) ?? 0);
  const s = a.size + b.size ? (2 * common) / (a.size + b.size) : 0;
  // A sentence added to a short paragraph: most of the old text is still there
  const kept = a.size >= 4 && b.size >= 4 ? (0.8 * common) / Math.min(a.size, b.size) : 0;
  const best = Math.max(s, kept);
  return best >= 0.35 ? best * Math.sqrt(Math.min(a.size, b.size)) : 0;
}

/** Pairs each chunk with its new version, in order; anchors identical chunks first so DP only runs on changed gaps. */
function align(A: Chunk[], B: Chunk[]): Op<Chunk>[] {
  // Fast-path: anchor on identical unique chunks (patience-style) to avoid O(N*M) likeness DP on long documents.
  const posA = new Map<string, number>();
  for (let i = 0; i < A.length; i++) if (A[i].key) posA.set(A[i].key, posA.has(A[i].key) ? -1 : i);
  const posB = new Map<string, number>();
  for (let j = 0; j < B.length; j++) if (B[j].key) posB.set(B[j].key, posB.has(B[j].key) ? -1 : j);
  const exact: [number, number][] = [];
  for (let i = 0; i < A.length; i++) {
    if (posA.get(A[i].key) !== i) continue;
    const j = posB.get(A[i].key);
    if (j !== undefined && j >= 0) exact.push([i, j]);
  }
  // Patience LIS on exact matches
  const anchors: [number, number][] = [];
  if (exact.length) {
    const tails: number[] = [];
    const prev = new Int32Array(exact.length).fill(-1);
    for (let k = 0; k < exact.length; k++) {
      const bj = exact[k][1];
      let lo = 0;
      let hi = tails.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (exact[tails[mid]][1] < bj) lo = mid + 1;
        else hi = mid;
      }
      if (lo > 0) prev[k] = tails[lo - 1];
      tails[lo] = k;
    }
    for (let cur = tails[tails.length - 1]; cur >= 0; cur = prev[cur]) anchors.push(exact[cur]);
    anchors.reverse();
  }
  const out: Op<Chunk>[] = [];
  let pa = 0;
  let pb = 0;
  for (const [ai, bi] of anchors) {
    if (ai > pa || bi > pb) out.push(...alignGap(A.slice(pa, ai), B.slice(pb, bi)));
    out.push({ op: 'eq', a: A[ai], b: B[bi] });
    pa = ai + 1;
    pb = bi + 1;
  }
  if (A.length > pa || B.length > pb) out.push(...alignGap(A.slice(pa), B.slice(pb)));
  return out;
}

function alignGap(A: Chunk[], B: Chunk[]): Op<Chunk>[] {
  if (!A.length) return B.map((b) => ({ op: 'ins', b }));
  if (!B.length) return A.map((a) => ({ op: 'del', a }));
  let pre = 0;
  while (pre < A.length && pre < B.length && A[pre].key === B[pre].key) pre++;
  let suf = 0;
  while (suf < A.length - pre && suf < B.length - pre && A[A.length - 1 - suf].key === B[B.length - 1 - suf].key) suf++;
  const same = (i: number, j: number): Op<Chunk> => ({ op: 'eq', a: A[i], b: B[j] });
  const head = Array.from({ length: pre }, (_, i) => same(i, i));
  const tail = Array.from({ length: suf }, (_, k) => same(A.length - suf + k, B.length - suf + k));
  const a = A.slice(pre, A.length - suf);
  const b = B.slice(pre, B.length - suf);
  if (!a.length && !b.length) return [...head, ...tail];
  if (a.length * b.length > 250_000) return [...head, ...lcs(a, b), ...tail];
  const w = b.length + 1;
  const best = new Float64Array((a.length + 1) * w);
  const scores = new Float64Array(Math.max(1, a.length * b.length));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      const s = (scores[i * b.length + j] = likeness(a[i], b[j]));
      best[i * w + j] = Math.max(best[(i + 1) * w + j], best[i * w + j + 1], s ? s + best[(i + 1) * w + j + 1] : 0);
    }
  }
  const mid: Op<Chunk>[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    const s = i < a.length && j < b.length ? scores[i * b.length + j] : 0;
    if (s && best[i * w + j] === s + best[(i + 1) * w + j + 1]) mid.push({ op: 'eq', a: a[i++], b: b[j++] });
    else if (j >= b.length || (i < a.length && best[(i + 1) * w + j] >= best[i * w + j + 1])) mid.push({ op: 'del', a: a[i++] });
    else mid.push({ op: 'ins', b: b[j++] });
  }
  return [...head, ...mid, ...tail];
}

// --- Writing -----------------------------------------------------------------------

class Marker {
  added = 0;
  deleted = 0;
  constructor(
    readonly level: MarkLevel,
    /** The paper's own commands that print something within a line */
    readonly inline: Set<string>,
  ) {}

  private count(atoms: Atom[]): number {
    return atoms.reduce((n, a) => n + (a.k === 'word' ? 1 : 0), 0);
  }

  body(oldText: string, newText: string): string {
    const A = chunks(atomize(oldText));
    const B = chunks(atomize(newText));
    let out = '';
    /** Deleted text held back: after \begin{itemize} nothing may be printed before the first \item */
    let held: string[] | null = null;
    for (const p of align(A.list, B.list)) {
      if (p.op === 'del') {
        const s = this.goneChunk(p.a);
        if (!s) continue;
        if (held) held.push(s);
        else out += `${/\n\s*\n\s*$/.test(out) || !out ? '' : '\n\n'}${s}`;
        continue;
      }
      const b = p.b;
      out += b.lead;
      const first = b.atoms[0];
      if (p.op === 'eq' && p.a.key === b.key) out += b.atoms.map((a) => a.s).join('');
      else if (p.op === 'eq') out += b.text ? this.inlineDiff(p.a.atoms, b.atoms) : this.blockDiff(p.a.atoms[0], first);
      else if (b.text) out += this.came(b.atoms);
      else out += first.k === 'env' || first.k === 'dmath' || first.k === 'cmd' ? this.cameBlock(first) : first.s;
      if (first.k === 'begin' && LIST_ENVS.has(bareName(first.name!))) held = [];
      else if (held && (first.name === 'item' || first.k === 'end')) {
        if (held.length) out += ` ${held.join('')}`;
        held = null;
      }
    }
    return out + B.tail;
  }

  /** Two versions of a paragraph, a title or a caption */
  inlineDiff(a: Atom[], b: Atom[]): string {
    const ops = lcs(a, b);
    let out = '';
    for (let i = 0; i < ops.length; ) {
      const op = ops[i];
      if (op.op === 'eq') {
        out += op.b.s;
        i++;
        continue;
      }
      const gone: Atom[] = [];
      const came: Atom[] = [];
      while (i < ops.length) {
        const o = ops[i];
        if (o.op === 'del') gone.push(o.a);
        else if (o.op === 'ins') came.push(o.b);
        else if (o.b.k === 'space' && i + 1 < ops.length && ops[i + 1].op !== 'eq') {
          gone.push(o.a);
          came.push(o.b);
        } else break;
        i++;
      }
      const [x, y] = [gone.filter((g) => g.k !== 'space'), came.filter((g) => g.k !== 'space')];
      if (x.length === 1 && y.length === 1 && x[0].k === 'cmd' && x[0].name === y[0].name && TEXT_CMDS.has(x[0].name!)) {
        const inner = this.argDiff(x[0].s, y[0].s);
        if (inner !== null) {
          out += (came[0].k === 'space' ? ' ' : '') + inner + (came.at(-1)!.k === 'space' ? ' ' : '');
          continue;
        }
      }
      const del = this.gone(gone);
      const ins = this.came(came);
      const apart = del && ins && !/\s$/.test(del) && !/^\s/.test(ins) ? ' ' : '';
      out += del + apart + ins;
    }
    return out;
  }

  /** \section{old} → \section{new}, with the change marked inside the argument */
  private argDiff(oldS: string, newS: string): string | null {
    const a = lastArg(oldS);
    const b = lastArg(newS);
    if (!a || !b) return null;
    return newS.slice(0, b.from) + this.inlineDiff(atomize(a.body), atomize(b.body)) + newS.slice(b.to);
  }

  private blockDiff(a: Atom, b: Atom): string {
    if (b.k === 'cmd') return this.argDiff(a.s, b.s) ?? b.s;
    if (b.k === 'dmath' || (b.k === 'env' && MATH_ENVS.has(bareName(b.name!)))) return this.goneBlock(a) + this.cameBlock(b);
    if (b.k === 'env' && FLOATS.has(bareName(b.name!))) return this.floatDiff(a, b);
    return this.cameBlock(b);
  }

  /** A figure or table: its caption word by word; a table's changed cells; a note when a picture changed */
  private floatDiff(a: Atom, b: Atom): string {
    const capA = commands(maskSource(a.s), ['caption'])[0]?.args[0];
    const capB = commands(maskSource(b.s), ['caption'])[0]?.args[0];
    const rest = (s: string, c?: { from: number; to: number }) => (c ? s.slice(0, c.from) + s.slice(c.to) : s).replace(/\\label\s*\{[^}]*\}/g, '').replace(/\s+/g, ' ');
    let note = '';
    let text = b.s;
    let cap = capB;
    const changed = rest(a.s, capA) !== rest(b.s, capB);
    const figure = /\\includegraphics|tikzpicture/.test(b.s);
    if (changed && figure) note = '\\DIFadd{[Figure changed]} ';
    if (cap) {
      const inner = capA ? this.inlineDiff(atomize(a.s.slice(capA.from, capA.to)), atomize(b.s.slice(cap.from, cap.to))) : this.came(atomize(b.s.slice(cap.from, cap.to)));
      const next = text.slice(0, cap.from) + note + inner + text.slice(cap.to);
      const shift = next.length - text.length;
      text = next;
      cap = { ...cap, to: cap.to + shift };
    }
    if (changed && !figure) {
      const cells = markCells(a.s, text);
      text = cells ?? colourFloat(text);
      if (cells) this.added++;
    }
    return text;
  }

  private cameBlock(a: Atom): string {
    if (a.k === 'cmd') {
      const g = lastArg(a.s);
      return g ? a.s.slice(0, g.from) + this.came(atomize(g.body)) + a.s.slice(g.to) : a.s;
    }
    const name = bareName(a.name ?? '');
    this.added++;
    if (a.k === 'dmath' || MATH_ENVS.has(name)) return `\\begingroup\\color{DIFblue}${a.s}\\endgroup{}`;
    if (FLOATS.has(name)) return colourFloat(a.s);
    if (/^(?:tabular|tabularx|minipage)$/.test(name)) return `{\\color{DIFblue}${a.s}}`;
    return a.s;
  }

  /** Added text: runs of it in blue, structure (\\, \label, \vspace …) left bare */
  came(atoms: Atom[]): string {
    this.added += this.count(atoms);
    let out = '';
    let run = '';
    const flush = () => {
      const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(run)!;
      out += m[2] ? `${m[1]}\\DIFadd{${m[2]}}${m[3]}` : run;
      run = '';
    };
    for (const a of atoms) {
      // \url and \href change catcodes for %/#; passing them as a macro argument to \DIFadd{} breaks TeX.
      const isUrlCmd = a.k === 'cmd' && (a.name === 'url' || a.name === 'href') && /[%#]/.test(a.s);
      if (isUrlCmd) {
        flush();
        out += `{\\color{DIFblue}${a.s}}`;
        continue;
      }
      const inline =
        a.k === 'word' || a.k === 'sym' || a.k === 'space' || a.k === 'math' || a.k === 'group' ||
        (a.k === 'cmd' && (TEXT_CMDS.has(a.name!) || INLINE_CMDS.has(a.name!) || REF_CMDS.has(a.name!) || /cite/.test(a.name!) || this.inline.has(a.name!)));
      if (inline) run += a.s;
      else {
        flush();
        out += a.k === 'env' || a.k === 'dmath' ? this.cameBlock(a) : a.s;
      }
    }
    flush();
    return out;
  }

  // --- Deleted text ---

  private goneChunk(c: Chunk): string {
    if (this.level === 'additions') {
      this.deleted += this.count(c.atoms);
      return '';
    }
    if (!c.text) return this.goneBlock(c.atoms[0]);
    const s = this.gone(c.atoms);
    return s.trim() ? `${s.trim()}\n\n` : '';
  }

  private goneBlock(a: Atom): string {
    if (this.level === 'additions') return '';
    const name = bareName(a.name ?? '');
    if (a.k === 'cmd') {
      const g = lastArg(a.s);
      const s = g ? this.gone(atomize(g.body)).trim() : '';
      return s ? `\n\n\\noindent{\\bfseries ${s}}\n\n` : '';
    }
    if (a.k === 'dmath' || MATH_ENVS.has(name)) {
      if (this.level !== 'full') return '\\DIFdel{[formula]} ';
      const body = a.s.replace(/\\label\s*\{[^}]*\}|\\(?:nonumber|notag)(?![a-zA-Z])|\\tag\*?\s*\{[^}]*\}/g, '');
      if (name === 'subequations') return '\\DIFdel{[formula]} ';
      const own = /^\\begin\{([a-z]+)\*?\}([\s\S]*)\\end\{[a-z]+\*?\}$/.exec(body);
      const plain = !own ? body : /^(?:equation|displaymath|math|dmath)$/.test(own[1]) ? `\\[${own[2].trim()}\\]` : `\\begin{${own[1]}*}${own[2]}\\end{${own[1]}*}`;
      // A blank line isn't allowed in a formula
      return `\\begingroup\\color{DIFred}${plain.replace(/\n\s*\n/g, '\n')}\\endgroup{}`;
    }
    if (a.k === 'env') {
      const what = /figure|scheme|chart/.test(name) ? 'figure' : /tab/.test(name) ? 'table' : null;
      if (!what) return '';
      const cap = commands(maskSource(a.s), ['caption'])[0]?.args[0];
      const text = cap ? this.plain(atomize(a.s.slice(cap.from, cap.to))) : '';
      return `\n\n\\DIFdel{[Deleted ${what}${text ? `: ${text}` : ''}]}\n\n`;
    }
    return '';
  }

  /** A deleted run within a paragraph */
  private gone(atoms: Atom[]): string {
    this.deleted += this.count(atoms);
    if (this.level === 'additions') return '';
    let out = '';
    let run = '';
    const flush = () => {
      const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(run)!;
      out += m[2] ? `${m[1] && ' '}\\DIFdel{${m[2].replace(/\s+/g, ' ')}}${m[3] && ' '}` : run && ' ';
      run = '';
    };
    for (const a of atoms) {
      const isUrlCmd = a.k === 'cmd' && (a.name === 'url' || a.name === 'href') && /[%#]/.test(a.s);
      if (isUrlCmd) {
        flush();
        if (this.level === 'full') out += `{\\color{DIFred}${a.s}}`;
        continue;
      }
      const whole =
        this.level === 'full' && (a.k === 'math' || (a.k === 'cmd' && (INLINE_CMDS.has(a.name!) || this.inline.has(a.name!))));
      if (whole) {
        flush();
        out += `\\DIFdelx{${a.s}}`;
      } else if (a.k === 'env' || a.k === 'dmath') {
        flush();
        out += this.goneBlock(a);
      } else run += this.plain([a]);
    }
    flush();
    return out;
  }

  /** Deleted text as plain words, safe inside \sout */
  private plain(atoms: Atom[]): string {
    let out = '';
    for (const a of atoms) {
      if (a.k === 'word') out += a.s;
      else if (a.k === 'sym') out += a.s === '~' || a.s === '\\ ' || a.s === '\\,' ? ' ' : /^[\^_#]$/.test(a.s) ? '' : /^\\[^%&_#${}]$/.test(a.s) ? '' : a.s;
      else if (a.k === 'space' || a.k === 'par' || a.k === 'struct') out += ' ';
      else if (a.k === 'math') out += '[formula]';
      else if (a.k === 'group') out += this.plain(atomize(a.s.slice(1, -1)));
      else if (a.k === 'cmd') {
        const uses = /cite/.test(a.name!) ? citations(a.s) : REF_CMDS.has(a.name!) ? references(a.s) : null;
        if (uses) out += uses.length ? `[${uses.map((u) => u.key.replace(/[\\{}$&#^_%~]/g, '-')).join(', ')}]` : '';
        else if (TEXT_CMDS.has(a.name!)) {
          const g = lastArg(a.s);
          const inner = g ? this.plain(atomize(g.body)) : '';
          out += a.name === 'footnote' ? ` [footnote: ${inner}]` : inner;
        } else if (a.name === 'ce' || /^text(?:sub|super)script$/.test(a.name!)) out += (lastArg(a.s)?.body ?? '').replace(/[\\{}$&#^_%~]/g, '');
      }
    }
    return out;
  }
}

/** The last braced argument of a command */
function lastArg(s: string): { from: number; to: number; body: string } | null {
  const m = /^\\[a-zA-Z@]+\*?/.exec(s);
  if (!m) return null;
  let last: { from: number; to: number; body: string } | null = null;
  let at = skipSpace(s, m[0].length);
  for (let g = groupAt(s, at); g; g = groupAt(s, at)) {
    if (s[g.from - 1] === '{') last = g;
    at = skipSpace(s, g.end);
  }
  return last;
}

/** All of a table (or figure) in blue: the colour goes right after \begin{table}[…] */
function colourFloat(s: string): string {
  const m = /^\\begin\{(?:long|wrap)?[a-z]+\*?\}\s*(?:\[[^\]]*\])?/.exec(s);
  if (!m || /^\\begin\{(?:longtable|wrap)/.test(s)) return s;
  return `${m[0]}\\color{DIFblue}${s.slice(m[0].length)}`;
}

const TABULAR = /\\begin\{(tabular\*?|tabularx|tabulary)\}/;

/** Colours the changed cells of a table's only tabular; null when its shape is too different or special. */
function markCells(oldS: string, newS: string): string | null {
  const inner = (s: string) => {
    const m = TABULAR.exec(s);
    if (!m || TABULAR.test(s.slice(m.index + 5))) return null;
    let from = m.index + m[0].length;
    for (let g = groupAt(s, skipSpace(s, from)); g; g = groupAt(s, skipSpace(s, from))) from = g.end;
    const to = s.indexOf(`\\end{${m[1]}}`, from);
    return to < 0 ? null : { from, to, rows: tableRows(s.slice(from, to)) };
  };
  const a = inner(oldS);
  const b = inner(newS);
  if (!a || !b) return null;
  const width = Math.max(...b.rows.map((r) => r.cells.length));
  if (Math.max(...a.rows.map((r) => r.cells.length)) !== width) return null;
  const key = (r: TableRow) => ({ r, key: r.cells.map(cellKey).join('&') });
  const ops = lcs(a.rows.map(key), b.rows.map(key));
  let out = '';
  for (let i = 0; i < ops.length; ) {
    const o = ops[i];
    if (o.op === 'eq') {
      out += o.b.r.source;
      i++;
      continue;
    }
    const gone: TableRow[] = [];
    const came: TableRow[] = [];
    for (; i < ops.length && ops[i].op !== 'eq'; i++) {
      const x = ops[i];
      if (x.op === 'del') gone.push(x.a.r);
      else if (x.op === 'ins') came.push(x.b.r);
    }
    came.forEach((r, n) => {
      const before = gone.length === came.length ? gone[n] : null;
      const cells = r.cells.map((c, k) => (before && cellKey(before.cells[k] ?? '') === cellKey(c) ? c : colourCell(c)));
      out += cells.join('&') + r.end;
    });
  }
  return newS.slice(0, b.from) + out + newS.slice(b.to);
}

const cellKey = (c: string) => c.replace(/\\(?:hline|toprule|midrule|bottomrule)\b|\\(?:cline|cmidrule)(?:\([a-z]+\))?\{[^}]*\}/g, '').replace(/\s+/g, ' ').trim();

function colourCell(c: string): string {
  const m = /^((?:\s|\\(?:hline|toprule|midrule|bottomrule|addlinespace)(?![a-zA-Z])(?:\[[^\]]*\])?|\\(?:cline|cmidrule)(?:\([a-z]+\))?\{[^}]*\})*)([\s\S]*?)(\s*)$/.exec(c)!;
  if (!m[2] || /^\\multi(?:column|row)/.test(m[2])) return c;
  return `${m[1]}{\\color{DIFblue}${m[2]}}${m[3]}`;
}

// --- The document ------------------------------------------------------------------

const DEFINITIONS = String.raw`
% --- Marked changes (SynTeX): added text in blue, deleted text in red ---
\makeatletter
\@ifpackageloaded{xcolor}{}{\@ifpackageloaded{color}{}{\usepackage{xcolor}}}
\@ifpackageloaded{ulem}{}{\usepackage[normalem]{ulem}}
\definecolor{DIFblue}{rgb}{0,0.2,0.85}
\definecolor{DIFred}{rgb}{0.8,0.05,0.05}
\DeclareRobustCommand{\DIFadd}[1]{\leavevmode{\color{DIFblue}#1}}
\DeclareRobustCommand{\DIFdel}[1]{\leavevmode{\color{DIFred}\sout{#1}}}
\DeclareRobustCommand{\DIFdelx}[1]{\leavevmode{\color{DIFred}#1}}
\AtBeginDocument{\@ifundefined{pdfstringdefDisableCommands}{}{%
  \pdfstringdefDisableCommands{\def\DIFadd#1{#1}\def\DIFdel#1{}\def\DIFdelx#1{}}}}
\makeatother
`;

interface Doc {
  preamble: string;
  body: string;
  end: string;
}

function split(tex: string): Doc | null {
  const text = withoutComments(tex);
  const masked = maskSource(text);
  const begin = /\\begin\s*\{document\}/.exec(masked);
  if (!begin) return null;
  const from = begin.index + begin[0].length;
  const end = masked.indexOf('\\end{document}', from);
  return { preamble: text.slice(0, begin.index), body: text.slice(from, end < 0 ? text.length : end), end: '\\end{document}\n' };
}

/** \newcommand definitions of a preamble: name → the whole definition */
function macros(preamble: string): Map<string, { source: string; body: string }> {
  const out = new Map<string, { source: string; body: string }>();
  const masked = maskSource(preamble);
  for (const m of masked.matchAll(/\\(?:re|provide)?newcommand\*?\s*\{?\s*\\([a-zA-Z]+)\s*\}?|\\DeclareRobustCommand\*?\s*\{?\s*\\([a-zA-Z]+)\s*\}?/g)) {
    let at = skipSpace(masked, m.index + m[0].length);
    for (let g = groupAt(masked, at); g; g = groupAt(masked, at)) {
      if (masked[at] === '{') {
        const name = m[1] ?? m[2];
        out.set(name, { source: `\\providecommand{\\${name}}${preamble.slice(m.index + m[0].length, g.end)}`, body: g.body });
        break;
      }
      at = skipSpace(masked, g.end);
    }
  }
  return out;
}

/** The new version with the changes since the old one marked. Throws when either isn't a whole document. */
export function markChanges(oldTex: string, newTex: string, level: MarkLevel = 'full'): MarkResult {
  const a = split(oldTex);
  const b = split(newTex);
  if (!a) throw new Error('The earlier version has no \\begin{document}');
  if (!b) throw new Error('The current version has no \\begin{document}');
  const newMacros = macros(b.preamble);
  const oldOnly = [...macros(a.preamble)].filter(([name]) => !newMacros.has(name));
  const block = /\\(?:begin|end|def|gdef|global|section|chapter|label|item|par|setcounter|includegraphics|newpage|clearpage|vspace)(?![a-zA-Z])/;
  const inline = new Set([...newMacros, ...oldOnly].filter(([, m]) => !block.test(m.body)).map(([name]) => name));
  const marker = new Marker(level, inline);

  let preamble = b.preamble;
  const title = (s: string) => commands(maskSource(s), ['title'])[0]?.args[0];
  const [t1, t2] = [title(a.preamble), title(b.preamble)];
  if (t1 && t2 && t1.body !== t2.body) {
    preamble = b.preamble.slice(0, t2.from) + marker.inlineDiff(atomize(a.preamble.slice(t1.from, t1.to)), atomize(b.preamble.slice(t2.from, t2.to))) + b.preamble.slice(t2.to);
  }
  const body = marker.body(a.body, b.body);
  // Commands only the earlier version had: its deleted text may use them
  const provided = level === 'full' ? oldOnly.map(([, m]) => `${m.source}\n`).join('') : '';
  return { tex: `${preamble.trimEnd()}\n${DEFINITIONS}${provided}\\begin{document}${body}${b.end}`, added: marker.added, deleted: marker.deleted };
}
