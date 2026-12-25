import katex from 'katex';
import 'katex/contrib/mhchem';
import 'katex/dist/katex.min.css';
import { StateField, type EditorState, type Extension } from '@codemirror/state';
import { EditorView, showTooltip, type Tooltip, type TooltipView, type ViewUpdate } from '@codemirror/view';
import { commentStart } from './comments';
import { keys } from './platform';

/**
 * Live preview of the formula under the cursor: while the cursor is inside $…$, $$…$$, \(…\), \[…\]
 * or a math environment, the typeset formula (KaTeX) is shown above it, so mistakes show without
 * compiling. It's a preview: KaTeX knows most of amsmath and mhchem (\ce), not every package.
 */

export interface MathRange {
  /** Start of the opening delimiter */
  from: number;
  /** End of the closing delimiter (or the cursor, while the closing one isn't typed yet) */
  to: number;
  /** What KaTeX renders */
  tex: string;
  display: boolean;
}

const MATH_ENVS = new Set([
  'equation', 'equation*', 'align', 'align*', 'alignat', 'alignat*', 'gather', 'gather*', 'multline', 'multline*',
  'flalign', 'flalign*', 'eqnarray', 'eqnarray*', 'displaymath', 'math',
]);

/**
 * What the preview renders each environment as: unnumbered (numbers in a small preview are always
 * 1, 2 … and crowd the formula), and close stand-ins for those KaTeX lacks (multline, flalign …).
 */
const ENV_STANDIN: Record<string, string> = {
  multline: 'gather*', flalign: 'align*', eqnarray: 'align*', displaymath: 'equation*', math: 'equation*',
};
const previewEnv = (env: string) => {
  const name = ENV_STANDIN[env.replace(/\*$/, '')] ?? env;
  return name.endsWith('*') ? name : `${name}*`;
};

type Open = { kind: '$' | '$$' | '\\(' | '\\[' } | { kind: 'env'; env: string };

/**
 * The math region around `pos` in `text` (a paragraph, which math can't span), `base` being the
 * paragraph's start in the document. Comments and escaped characters (\$, \%) are skipped.
 */
export function findMath(text: string, pos: number, base = 0): MathRange | null {
  let open: Open | null = null;
  let start = 0;
  let contentStart = 0;
  const at = pos - base;
  const done = (end: number, contentEnd: number): MathRange | null => {
    if (!open || at <= start || at >= end) return null;
    if (open.kind === 'env') {
      const env = previewEnv(open.env);
      const body = text.slice(contentStart, contentEnd);
      return { from: base + start, to: base + end, tex: `\\begin{${env}}${body}\\end{${env}}`, display: true };
    }
    return { from: base + start, to: base + end, tex: text.slice(contentStart, contentEnd), display: open.kind !== '$' && open.kind !== '\\(' };
  };

  for (let i = 0; i < text.length; ) {
    const c = text[i];
    if (c === '%') {
      const nl = text.indexOf('\n', i);
      i = nl < 0 ? text.length : nl;
      continue;
    }
    if (c === '\\') {
      const env = /^\\(begin|end)\{([^}]*)\}/.exec(text.slice(i, i + 40));
      if (env && MATH_ENVS.has(env[2])) {
        if (env[1] === 'begin' && !open) {
          open = { kind: 'env', env: env[2] };
          start = i;
          contentStart = i + env[0].length;
        } else if (env[1] === 'end' && open?.kind === 'env' && open.env === env[2]) {
          const found = done(i + env[0].length, i);
          if (found) return found;
          open = null;
        }
        i += env[0].length;
        continue;
      }
      const two = text.slice(i, i + 2);
      if ((two === '\\(' || two === '\\[') && !open) {
        open = { kind: two };
        start = i;
        contentStart = i + 2;
      } else if (open && ((two === '\\)' && open.kind === '\\(') || (two === '\\]' && open.kind === '\\['))) {
        const found = done(i + 2, i);
        if (found) return found;
        open = null;
      }
      i += 2; // also skips escapes: \$ \% \\ …
      continue;
    }
    if (c === '$') {
      if (!open) {
        const kind: '$' | '$$' = text[i + 1] === '$' ? '$$' : '$';
        open = { kind };
        start = i;
        contentStart = i + kind.length;
        i += kind.length;
        continue;
      }
      // When already inside single-dollar inline math ($x$$y$), treat the next $ as closing it.
      const kind: '$' | '$$' = open.kind === '$' ? '$' : text[i + 1] === '$' ? '$$' : '$';
      if (open.kind === kind) {
        const found = done(i + kind.length, i);
        if (found) return found;
        open = null;
      }
      i += kind.length;
      continue;
    }
    i++;
  }
  // Not closed yet (being typed): preview up to the cursor.
  return open && at > contentStart ? done(text.length + 1, at) : null;
}

/** The paragraph around `pos` (math can't contain a blank line), at most 200 lines each way. */
function paragraphAt(state: EditorState, pos: number): { from: number; text: string } {
  const doc = state.doc;
  const blank = (n: number) => !doc.line(n).text.trim();
  let first = doc.lineAt(pos).number;
  let last = first;
  for (let k = 0; k < 200 && first > 1 && !blank(first - 1); k++) first--;
  for (let k = 0; k < 200 && last < doc.lines && !blank(last + 1); k++) last++;
  const from = doc.line(first).from;
  return { from, text: doc.sliceString(from, doc.line(last).to) };
}

/** A complete formula in the source: where it is, its delimiters and what's between them. */
export interface MathSource {
  from: number;
  to: number;
  /** The whole formula as written, delimiters included */
  source: string;
  /** Opening and closing delimiters as written: $, $$, \(, \[, or \begin{env} … \end{env} */
  open: string;
  close: string;
  body: string;
  /** The environment's name (equation, align* …), for formulas written as one */
  env?: string;
}

/** The closed formula around the cursor, as written (for editing it); null outside math. */
export function mathSourceAt(state: EditorState): MathSource | null {
  const pos = state.selection.main.head;
  const { from, text } = paragraphAt(state, pos);
  const range = findMath(text, pos, from);
  if (!range || range.to > from + text.length) return null; // not closed yet
  const source = state.sliceDoc(range.from, range.to);
  const env = /^\\begin\{([^}]+)\}/.exec(source);
  if (env) {
    const open = env[0];
    const close = `\\end{${env[1]}}`;
    if (!source.endsWith(close)) return null;
    return { from: range.from, to: range.to, source, open, close, body: source.slice(open.length, -close.length), env: env[1] };
  }
  const open = ['$$', '\\[', '\\(', '$'].find((d) => source.startsWith(d));
  if (!open) return null;
  const close = open === '\\[' ? '\\]' : open === '\\(' ? '\\)' : open;
  if (!source.endsWith(close) || source.length < open.length + close.length) return null;
  return { from: range.from, to: range.to, source, open, close, body: source.slice(open.length, source.length - close.length) };
}

function mathAtCursor(state: EditorState): MathRange | null {
  const sel = state.selection.main;
  const pos = sel.head;
  const { from, text } = paragraphAt(state, pos);
  const range = findMath(text, pos, from);
  if (!range || (!sel.empty && (sel.from < range.from || sel.to > range.to))) return null;
  // Labels don't change how a formula looks, and KaTeX doesn't know \label.
  return { ...range, tex: range.tex.replace(/\\label\{[^}]*\}/g, '') };
}

// --- Macros ------------------------------------------------------------------

/** The {…} group starting at text[i] ("{" expected); returns its content and the index after it. */
function group(text: string, i: number): [string, number] | null {
  while (text[i] === ' ' || text[i] === '\n') i++;
  if (text[i] !== '{') return null;
  let depth = 0;
  for (let j = i; j < text.length; j++) {
    if (text[j] === '\\') j++;
    else if (text[j] === '{') depth++;
    else if (text[j] === '}' && --depth === 0) return [text.slice(i + 1, j), j + 1];
  }
  return null;
}

/** siunitx is common in papers and unknown to KaTeX; a rough stand-in for the preview. */
const BUILTIN_MACROS: Record<string, string> = {
  '\\SI': '#1\\,\\mathrm{#2}',
  '\\qty': '#1\\,\\mathrm{#2}',
  '\\si': '\\mathrm{#1}',
  '\\unit': '\\mathrm{#1}',
  '\\num': '#1',
  '\\degree': '^\\circ',
  '\\celsius': '^\\circ\\mathrm{C}',
};

/** \newcommand, \renewcommand and \DeclareMathOperator in the preamble, so the preview uses them. */
export function preambleMacros(preamble: string): Record<string, string> {
  const macros: Record<string, string> = { ...BUILTIN_MACROS };
  // Strip % comments so commented-out \newcommand definitions don't override real macros.
  const clean = preamble
    .split('\n')
    .map((line) => {
      const at = commentStart(line);
      return at < 0 ? line : line.slice(0, at);
    })
    .join('\n');
  const re = /\\(newcommand|renewcommand|providecommand|DeclareMathOperator)\*?\s*(\{\\[a-zA-Z]+\}|\\[a-zA-Z]+)/g;
  for (const m of clean.matchAll(re)) {
    const name = m[2].replace(/[{}]/g, '');
    let i = m.index! + m[0].length;
    if (m[1] !== 'DeclareMathOperator') {
      const args = /^\s*\[\d\]/.exec(clean.slice(i));
      if (args) {
        i += args[0].length;
        // Skip optional default-argument group: \newcommand{\foo}[2][default]{body}
        while (clean[i] === ' ' || clean[i] === '\n') i++;
        if (clean[i] === '[') {
          let depth = 0;
          for (let j = i; j < clean.length; j++) {
            if (clean[j] === '\\') j++;
            else if (clean[j] === '[') depth++;
            else if (clean[j] === ']' && --depth === 0) {
              i = j + 1;
              break;
            }
          }
        }
      }
    }
    const body = group(clean, i);
    if (!body) continue;
    macros[name] = m[1] === 'DeclareMathOperator' ? `\\operatorname{${body[0]}}` : body[0];
  }
  return macros;
}

const BEGIN_DOCUMENT = '\\begin{document}';
let macroCache: { doc: EditorState['doc'] | null; preamble: string | null; macros: Record<string, string> } = {
  doc: null,
  preamble: null,
  macros: BUILTIN_MACROS,
};
/** The preview's macros: the document's own (\newcommand …) and stand-ins for siunitx. */
export function macrosFor(state: EditorState): Record<string, string> {
  // Exact Text instance hit (e.g. cursor moves without edits).
  if (macroCache.doc === state.doc) return macroCache.macros;
  const { preamble: known } = macroCache;
  // Fast prefix check when the document has a known preamble (including empty preamble at offset 0).
  if (known !== null && known.length > 0 && state.doc.sliceString(0, known.length + BEGIN_DOCUMENT.length) === known + BEGIN_DOCUMENT) {
    macroCache.doc = state.doc;
    return macroCache.macros;
  }
  const doc = state.doc.toString();
  const end = doc.indexOf(BEGIN_DOCUMENT);
  const preamble = end < 0 ? '' : doc.slice(0, end);
  if (preamble !== known) {
    macroCache = { doc: state.doc, preamble, macros: preamble ? preambleMacros(preamble) : BUILTIN_MACROS };
  } else {
    macroCache.doc = state.doc;
  }
  return macroCache.macros;
}

// --- Tooltip -----------------------------------------------------------------

class PreviewView implements TooltipView {
  dom = document.createElement('div');
  private body = document.createElement('div');
  private error = document.createElement('div');
  private shown = '';

  constructor(view: EditorView) {
    this.dom.className = 'cm-math-preview';
    this.body.className = 'cm-math-preview-body';
    this.error.className = 'cm-math-preview-error';
    const hint = document.createElement('div');
    hint.className = 'cm-math-preview-hint';
    hint.textContent = keys('Ctrl+Shift+M: edit in the formula editor');
    this.dom.append(this.body, this.error, hint);
    this.render(view.state);
  }

  update(u: ViewUpdate) {
    if (u.docChanged || u.selectionSet) this.render(u.state);
  }

  private render(state: EditorState) {
    const range = state.field(previewField).range;
    if (!range) return;
    const key = `${range.display}|${range.tex}`;
    if (key === this.shown) return;
    try {
      // KaTeX may add to the macro table (\def); give it a copy.
      const html = katex.renderToString(range.tex, {
        displayMode: range.display,
        throwOnError: true,
        macros: { ...macrosFor(state) },
        trust: false,
        strict: false,
      });
      this.body.innerHTML = html;
      this.body.classList.remove('stale');
      this.error.textContent = '';
      this.shown = key;
    } catch (e) {
      // Keep the last good formula (dimmed) and say what's wrong, unless a command is still being
      // typed ("\fr" on the way to "\frac"): that error would only flash by.
      this.body.classList.add('stale');
      const head = state.selection.main.head;
      const typing = /\\[a-zA-Z]*$/.test(state.sliceDoc(Math.max(0, head - 40), head));
      this.error.textContent = typing ? '' : (e as Error).message.replace(/^KaTeX parse error: /, '');
      if (!this.body.innerHTML.trim()) this.body.textContent = '…';
      this.shown = '';
    }
  }
}

const previewField = StateField.define<{ range: MathRange | null; tip: Tooltip | null }>({
  create: (state) => build(state, null),
  update: (value, tr) => (tr.docChanged || tr.selection ? build(tr.state, value.tip) : value),
  provide: (f) => showTooltip.from(f, (v) => v.tip),
});

function build(state: EditorState, prev: Tooltip | null): { range: MathRange | null; tip: Tooltip | null } {
  const range = mathAtCursor(state);
  if (!range || !range.tex.trim()) return { range: null, tip: null };
  // The same tooltip object while the formula's start doesn't move, so it updates instead of flickering.
  const tip = prev && prev.pos === range.from ? prev : { pos: range.from, above: true, create: (view: EditorView) => new PreviewView(view) };
  return { range, tip };
}

const previewTheme = EditorView.baseTheme({
  '.cm-tooltip.cm-math-preview': {
    padding: '6px 12px',
    maxWidth: 'min(640px, 90%)',
    overflowX: 'auto',
    background: 'var(--raised)',
    color: 'var(--text)',
    border: '1px solid var(--border)',
    borderRadius: '6px',
    boxShadow: 'var(--shadow-lg)',
  },
  '.cm-math-preview-body': { fontSize: '1.15em', minHeight: '1.4em' },
  '.cm-math-preview-body .katex-display': { margin: '2px 0' },
  // \tag{…} written by hand
  '.cm-math-preview-body .tag': { display: 'none' },
  '.cm-math-preview-body.stale': { opacity: 0.35 },
  '.cm-math-preview-error': { font: '12px system-ui, sans-serif', color: 'var(--fail)', maxWidth: '520px' },
  '.cm-math-preview-error:empty': { display: 'none' },
  '.cm-math-preview-hint': { font: '11px system-ui, sans-serif', color: 'var(--muted)', marginTop: '2px', textAlign: 'right' },
});

export const mathPreview: Extension = [previewField, previewTheme];
