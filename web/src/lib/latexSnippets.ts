import { snippetCompletion, startCompletion, type Completion } from '@codemirror/autocomplete';
import type { EditorView } from '@codemirror/view';

/*
 * Commands and environments offered while typing "\" or "\begin{".
 *
 * Templates use CodeMirror snippet fields: #{1}, #{2} … are the places Tab moves through, #{0} is
 * where the cursor ends up, and a number used twice is typed in both places at once. A literal
 * brace after a backslash (\{ \}) must be written \\{ \\}, since the snippet parser unescapes \{.
 */

type Entry = [label: string, template: string | null, detail?: string];

const GREEK: Entry[] = (
  [
    ['alpha', 'α'], ['beta', 'β'], ['gamma', 'γ'], ['delta', 'δ'], ['epsilon', 'ϵ'], ['varepsilon', 'ε'],
    ['zeta', 'ζ'], ['eta', 'η'], ['theta', 'θ'], ['vartheta', 'ϑ'], ['iota', 'ι'], ['kappa', 'κ'],
    ['lambda', 'λ'], ['mu', 'μ'], ['nu', 'ν'], ['xi', 'ξ'], ['pi', 'π'], ['rho', 'ρ'], ['sigma', 'σ'],
    ['tau', 'τ'], ['upsilon', 'υ'], ['phi', 'ϕ'], ['varphi', 'φ'], ['chi', 'χ'], ['psi', 'ψ'], ['omega', 'ω'],
    ['Gamma', 'Γ'], ['Delta', 'Δ'], ['Theta', 'Θ'], ['Lambda', 'Λ'], ['Xi', 'Ξ'], ['Pi', 'Π'], ['Sigma', 'Σ'],
    ['Upsilon', 'Υ'], ['Phi', 'Φ'], ['Psi', 'Ψ'], ['Omega', 'Ω'],
  ] as const
).map(([name, glyph]) => [name, null, glyph]);

const SYMBOLS: Entry[] = (
  [
    ['infty', '∞'], ['partial', '∂'], ['nabla', '∇'], ['cdot', '⋅'], ['times', '×'], ['div', '÷'], ['pm', '±'],
    ['mp', '∓'], ['leq', '≤'], ['geq', '≥'], ['neq', '≠'], ['approx', '≈'], ['equiv', '≡'], ['sim', '∼'],
    ['simeq', '≃'], ['propto', '∝'], ['ll', '≪'], ['gg', '≫'], ['to', '→'], ['rightarrow', '→'],
    ['leftarrow', '←'], ['Rightarrow', '⇒'], ['Leftrightarrow', '⇔'], ['rightleftharpoons', '⇌'], ['in', '∈'],
    ['notin', '∉'], ['subset', '⊂'], ['subseteq', '⊆'], ['cup', '∪'], ['cap', '∩'], ['forall', '∀'],
    ['exists', '∃'], ['emptyset', '∅'], ['ldots', '…'], ['cdots', '⋯'], ['circ', '∘'],
    ['hbar', 'ℏ'], ['ell', 'ℓ'], ['angle', '∠'], ['perp', '⊥'], ['parallel', '∥'], ['langle', '⟨'],
    ['rangle', '⟩'], ['quad', 'space'], ['qquad', 'wide space'], ['log', 'log'], ['ln', 'ln'], ['exp', 'exp'],
    ['sin', 'sin'], ['cos', 'cos'], ['tan', 'tan'], ['max', 'max'], ['min', 'min'],
  ] as const
).map(([name, glyph]) => [name, null, glyph]);

const MATH: Entry[] = [
  ['frac', '\\frac{#{1}}{#{2}}#{0}', 'a/b'],
  ['dfrac', '\\dfrac{#{1}}{#{2}}#{0}', 'a/b, full size'],
  ['tfrac', '\\tfrac{#{1}}{#{2}}#{0}', 'a/b, small'],
  ['sqrt', '\\sqrt{#{1}}#{0}', '√x'],
  ['sqrt[n]', '\\sqrt[#{1}]{#{2}}#{0}', 'ⁿ√x'],
  ['sum', '\\sum_{#{1}}^{#{2}} #{0}', 'Σ'],
  ['prod', '\\prod_{#{1}}^{#{2}} #{0}', 'Π'],
  ['int', '\\int_{#{1}}^{#{2}} #{3} \\,\\mathrm{d}#{4}#{0}', '∫ … dx'],
  ['iint', '\\iint_{#{1}} #{0}', '∬'],
  ['oint', '\\oint_{#{1}} #{0}', '∮'],
  ['lim', '\\lim_{#{1} \\to #{2}} #{0}', 'lim'],
  ['binom', '\\binom{#{1}}{#{2}}#{0}', '(n k)'],
  ['mathrm', '\\mathrm{#{1}}#{0}', 'upright'],
  ['mathbf', '\\mathbf{#{1}}#{0}', 'bold'],
  ['mathit', '\\mathit{#{1}}#{0}', 'italic'],
  ['mathcal', '\\mathcal{#{1}}#{0}', '𝒜'],
  ['mathbb', '\\mathbb{#{1}}#{0}', 'ℝ'],
  ['boldsymbol', '\\boldsymbol{#{1}}#{0}', 'bold symbol'],
  ['text', '\\text{#{1}}#{0}', 'text in math'],
  ['operatorname', '\\operatorname{#{1}}#{0}', 'operator'],
  ['hat', '\\hat{#{1}}#{0}', 'x̂'],
  ['bar', '\\bar{#{1}}#{0}', 'x̄'],
  ['vec', '\\vec{#{1}}#{0}', 'x⃗'],
  ['dot', '\\dot{#{1}}#{0}', 'ẋ'],
  ['ddot', '\\ddot{#{1}}#{0}', 'ẍ'],
  ['tilde', '\\tilde{#{1}}#{0}', 'x̃'],
  ['overline', '\\overline{#{1}}#{0}', 'line over'],
  ['underbrace', '\\underbrace{#{1}}_{#{2}}#{0}', 'brace under'],
  ['overbrace', '\\overbrace{#{1}}^{#{2}}#{0}', 'brace over'],
  ['left(', '\\left( #{1} \\right)#{0}', '( … )'],
  ['left[', '\\left[ #{1} \\right]#{0}', '[ … ]'],
  ['left\\{', '\\left\\\\{ #{1} \\right\\\\}#{0}', '{ … }'],
  ['left|', '\\left| #{1} \\right|#{0}', '| … |'],
  ['xrightarrow', '\\xrightarrow{#{1}}#{0}', 'arrow with text'],
  ['ce', '\\ce{#{1}}#{0}', 'chemistry (mhchem)'],
  ['SI', '\\SI{#{1}}{#{2}}#{0}', 'number + unit (siunitx)'],
  ['tag', '\\tag{#{1}}#{0}', 'equation number'],
];

const TEXT: Entry[] = [
  ['section', '\\section{#{1}}#{0}', 'heading'],
  ['subsection', '\\subsection{#{1}}#{0}', 'heading'],
  ['subsubsection', '\\subsubsection{#{1}}#{0}', 'heading'],
  ['paragraph', '\\paragraph{#{1}}#{0}', 'heading'],
  ['textbf', '\\textbf{#{1}}#{0}', 'bold'],
  ['textit', '\\textit{#{1}}#{0}', 'italic'],
  ['emph', '\\emph{#{1}}#{0}', 'emphasis'],
  ['texttt', '\\texttt{#{1}}#{0}', 'monospace'],
  ['textsuperscript', '\\textsuperscript{#{1}}#{0}', 'superscript'],
  ['textsubscript', '\\textsubscript{#{1}}#{0}', 'subscript'],
  ['footnote', '\\footnote{#{1}}#{0}', ''],
  ['label', '\\label{#{1}}#{0}', ''],
  ['ref', '\\ref{#{1}}#{0}', ''],
  ['eqref', '\\eqref{#{1}}#{0}', '(1)'],
  ['cite', '\\cite{#{1}}#{0}', ''],
  ['caption', '\\caption{#{1}}#{0}', ''],
  ['includegraphics', '\\includegraphics[width=\\linewidth]{#{1}}#{0}', 'figure file'],
  ['input', '\\input{#{1}}#{0}', 'another .tex file'],
  ['usepackage', '\\usepackage{#{1}}#{0}', ''],
  ['item', '\\item #{0}', 'list item'],
  ['centering', '\\centering', ''],
  ['noindent', '\\noindent', ''],
];

/** Environment bodies; the template starts right after "\begin{". */
const ENVIRONMENTS: [name: string, body: string, detail: string][] = [
  ['equation', '\t#{1}\n\t\\label{eq:#{2}}', 'numbered equation'],
  ['equation*', '\t#{1}', 'unnumbered equation'],
  ['align', '\t#{1} &= #{2} \\\\\n\t#{3} &= #{4}', 'aligned equations'],
  ['align*', '\t#{1} &= #{2} \\\\\n\t#{3} &= #{4}', 'aligned, unnumbered'],
  ['gather', '\t#{1} \\\\\n\t#{2}', 'centred equations'],
  ['multline', '\t#{1} \\\\\n\t#{2}', 'long equation'],
  ['cases', '\t#{1} & \\text{if } #{2} \\\\\n\t#{3} & \\text{otherwise}', 'piecewise (in math)'],
  ['aligned', '\t#{1} &= #{2} \\\\\n\t#{3} &= #{4}', 'aligned block (in math)'],
  ['split', '\t#{1} &= #{2} \\\\\n\t&= #{3}', 'split one equation'],
  ['pmatrix', '\t#{1} & #{2} \\\\\n\t#{3} & #{4}', '( matrix )'],
  ['bmatrix', '\t#{1} & #{2} \\\\\n\t#{3} & #{4}', '[ matrix ]'],
  ['figure', '\t\\centering\n\t\\includegraphics[width=\\linewidth]{#{1}}\n\t\\caption{#{2}}\n\t\\label{fig:#{3}}', 'figure'],
  ['table', '\t\\centering\n\t\\caption{#{1}}\n\t\\label{tab:#{2}}\n\t\\begin{tabular}{#{3}}\n\t\t#{4}\n\t\\end{tabular}', 'table'],
  ['tabular', '\t#{2}', 'table body'],
  ['itemize', '\t\\item #{1}', 'bulleted list'],
  ['enumerate', '\t\\item #{1}', 'numbered list'],
  ['center', '\t#{1}', ''],
  ['abstract', '\t#{1}', ''],
];

const ENV_ARGS: Record<string, string> = { figure: '[htbp]', table: '[htbp]', tabular: '{#{1}}' };

function envTemplate(name: string, body: string): string {
  return `${name}}${ENV_ARGS[name] ?? ''}\n${body}\n\\end{${name}}#{0}`;
}

/** Writes "\begin{}" and opens the environment list inside the braces. */
function applyBegin(view: EditorView, _c: Completion, from: number, to: number) {
  view.dispatch({ changes: { from, to, insert: '\\begin{}' }, selection: { anchor: from + 7 } });
  startCompletion(view);
}

function toCompletion([label, template, detail]: Entry, type: string, boost = 0): Completion {
  const option = { label: `\\${label}`, type, detail, boost };
  return template ? snippetCompletion(template, option) : { ...option, apply: `\\${label}` };
}

export const COMMAND_OPTIONS: Completion[] = [
  { label: '\\begin', type: 'keyword', detail: 'environment…', apply: applyBegin, boost: 1 },
  ...MATH.map((e) => toCompletion(e, 'function')),
  ...GREEK.map((e) => toCompletion(e, 'constant')),
  ...SYMBOLS.map((e) => toCompletion(e, 'constant', -1)),
  ...TEXT.map((e) => toCompletion(e, 'keyword')),
];

export const ENVIRONMENT_OPTIONS: Completion[] = ENVIRONMENTS.map(([name, body, detail]) =>
  snippetCompletion(envTemplate(name, body), { label: name, type: 'type', detail }),
);
