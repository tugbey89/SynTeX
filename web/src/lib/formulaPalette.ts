/**
 * The formula editor's palette. `tex` is what's inserted; \square marks a slot to fill (Tab jumps
 * to the next one, and selected text goes into the first). `show` is what the button displays when
 * it differs; `name` is the tooltip and what the search matches, with `also` (other words for it).
 */
export interface PaletteItem {
  tex: string;
  show?: string;
  name: string;
  also?: string;
}
export interface PaletteGroup {
  id: string;
  label: string;
  note?: string;
  items: PaletteItem[];
  /** Wide buttons (whole formulas) */
  wide?: boolean;
}

const S = '\\square';
const cmd = (names: string, label = (n: string) => n) =>
  names.split(' ').map((n): PaletteItem => ({ tex: `\\${n}`, name: label(n) }));

export const PALETTE: PaletteGroup[] = [
  {
    id: 'struct',
    label: 'Structures',
    items: [
      { tex: `\\frac{${S}}{${S}}`, name: 'Fraction', also: 'frac divide' },
      { tex: `\\sqrt{${S}}`, name: 'Square root', also: 'sqrt' },
      { tex: `\\sqrt[${S}]{${S}}`, name: 'n-th root', also: 'sqrt' },
      { tex: `${S}^{${S}}`, name: 'Superscript', also: 'power exponent' },
      { tex: `${S}_{${S}}`, name: 'Subscript', also: 'index' },
      { tex: `${S}_{${S}}^{${S}}`, name: 'Sub- and superscript' },
      { tex: `\\sum_{${S}}^{${S}}`, name: 'Sum', also: 'sigma series' },
      { tex: `\\prod_{${S}}^{${S}}`, name: 'Product', also: 'pi' },
      { tex: `\\int_{${S}}^{${S}} ${S} \\,\\mathrm{d}${S}`, name: 'Integral', also: 'int' },
      { tex: `\\iint_{${S}} ${S}`, name: 'Double integral' },
      { tex: `\\oint_{${S}} ${S}`, name: 'Contour integral' },
      { tex: `\\lim_{${S} \\to ${S}}`, name: 'Limit', also: 'lim' },
      { tex: `\\frac{\\mathrm{d}${S}}{\\mathrm{d}${S}}`, name: 'Derivative', also: 'diff' },
      { tex: `\\frac{\\partial ${S}}{\\partial ${S}}`, name: 'Partial derivative', also: 'partial' },
      { tex: `\\left( ${S} \\right)`, name: 'Parentheses that grow', also: 'brackets left right' },
      { tex: `\\left[ ${S} \\right]`, name: 'Square brackets that grow' },
      { tex: `\\left\\{ ${S} \\right\\}`, name: 'Braces that grow', also: 'curly' },
      { tex: `\\left| ${S} \\right|`, name: 'Absolute value', also: 'abs norm' },
      { tex: `\\left\\langle ${S} \\right\\rangle`, name: 'Angle brackets', also: 'expectation bra ket' },
      { tex: `\\binom{${S}}{${S}}`, name: 'Binomial', also: 'choose' },
      { tex: `\\overline{${S}}`, name: 'Overline', also: 'mean bar' },
      { tex: `\\underbrace{${S}}_{${S}}`, name: 'Underbrace' },
      { tex: `\\overset{${S}}{${S}}`, name: 'Symbol over', also: 'overset' },
      { tex: `\\text{${S}}`, show: '\\text{abc}', name: 'Text in a formula', also: 'words' },
    ],
  },
  {
    id: 'greek',
    label: 'Greek',
    items: [
      ...cmd('alpha beta gamma delta epsilon varepsilon zeta eta theta vartheta iota kappa lambda mu nu xi pi varpi rho varrho sigma varsigma tau upsilon phi varphi chi psi omega'),
      ...cmd('Gamma Delta Theta Lambda Xi Pi Sigma Upsilon Phi Psi Omega'),
    ],
  },
  {
    id: 'ops',
    label: 'Operators',
    items: [
      { tex: '\\pm', name: 'Plus-minus' }, { tex: '\\mp', name: 'Minus-plus' }, { tex: '\\times', name: 'Times', also: 'multiply cross' },
      { tex: '\\div', name: 'Divide' }, { tex: '\\cdot', name: 'Dot product', also: 'multiply' }, { tex: '\\ast', name: 'Asterisk' },
      { tex: '\\circ', name: 'Circle', also: 'compose' }, { tex: '\\bullet', name: 'Bullet' }, { tex: '\\otimes', name: 'Tensor product' },
      { tex: '\\oplus', name: 'Direct sum' }, { tex: '\\cup', name: 'Union' }, { tex: '\\cap', name: 'Intersection' },
      { tex: '\\setminus', name: 'Set minus' }, { tex: '\\nabla', name: 'Nabla', also: 'gradient del' }, { tex: '\\partial', name: 'Partial' },
      { tex: '\\infty', name: 'Infinity' }, { tex: '\\hbar', name: 'h-bar', also: 'planck reduced' }, { tex: '\\ell', name: 'Script l' },
      { tex: '\\forall', name: 'For all' }, { tex: '\\exists', name: 'Exists' }, { tex: '\\neg', name: 'Not' },
      { tex: '\\land', name: 'And' }, { tex: '\\lor', name: 'Or' }, { tex: '\\emptyset', name: 'Empty set' },
      { tex: '\\dagger', name: 'Dagger', also: 'adjoint' }, { tex: '\\star', name: 'Star' }, { tex: '\\angle', name: 'Angle' },
      { tex: '^\\circ', name: 'Degree', also: 'deg' }, { tex: '\\cdots', name: 'Centred dots', also: 'ellipsis' },
      { tex: '\\ldots', name: 'Low dots', also: 'ellipsis' }, { tex: '\\vdots', name: 'Vertical dots' }, { tex: '\\ddots', name: 'Diagonal dots' },
    ],
  },
  {
    id: 'rel',
    label: 'Relations',
    items: [
      { tex: '\\neq', name: 'Not equal' }, { tex: '\\approx', name: 'Approximately' }, { tex: '\\sim', name: 'Similar', also: 'tilde scales' },
      { tex: '\\simeq', name: 'Asymptotically equal' }, { tex: '\\cong', name: 'Congruent' }, { tex: '\\equiv', name: 'Identical', also: 'defined' },
      { tex: '\\propto', name: 'Proportional to' }, { tex: '\\le', name: 'Less or equal', also: 'leq' }, { tex: '\\ge', name: 'Greater or equal', also: 'geq' },
      { tex: '\\ll', name: 'Much less' }, { tex: '\\gg', name: 'Much greater' }, { tex: '\\in', name: 'Element of' },
      { tex: '\\notin', name: 'Not element of' }, { tex: '\\subset', name: 'Subset' }, { tex: '\\subseteq', name: 'Subset or equal' },
      { tex: '\\supset', name: 'Superset' }, { tex: '\\perp', name: 'Perpendicular' }, { tex: '\\parallel', name: 'Parallel' },
      { tex: '\\mid', name: 'Divides', also: 'given' }, { tex: '\\coloneqq', name: 'Defined as', also: 'colon equals' },
    ],
  },
  {
    id: 'arrows',
    label: 'Arrows',
    items: [
      { tex: '\\to', name: 'To', also: 'right arrow' }, { tex: '\\leftarrow', name: 'Left arrow' }, { tex: '\\leftrightarrow', name: 'Both ways' },
      { tex: '\\Rightarrow', name: 'Implies', also: 'double arrow' }, { tex: '\\Leftarrow', name: 'Implied by' }, { tex: '\\Leftrightarrow', name: 'If and only if', also: 'iff' },
      { tex: '\\mapsto', name: 'Maps to' }, { tex: '\\uparrow', name: 'Up' }, { tex: '\\downarrow', name: 'Down' },
      { tex: '\\longrightarrow', name: 'Long arrow' }, { tex: '\\rightleftharpoons', name: 'Equilibrium', also: 'reversible harpoons' },
      { tex: `\\xrightarrow{${S}}`, name: 'Arrow with text', also: 'reaction condition' },
    ],
  },
  {
    id: 'accents',
    label: 'Accents & fonts',
    items: [
      { tex: `\\hat{${S}}`, name: 'Hat', also: 'operator estimate' }, { tex: `\\bar{${S}}`, name: 'Bar', also: 'mean' },
      { tex: `\\tilde{${S}}`, name: 'Tilde' }, { tex: `\\dot{${S}}`, name: 'Dot', also: 'time derivative' },
      { tex: `\\ddot{${S}}`, name: 'Double dot' }, { tex: `\\vec{${S}}`, name: 'Vector arrow' },
      { tex: `\\mathbf{${S}}`, name: 'Bold', also: 'vector matrix' }, { tex: `\\boldsymbol{${S}}`, name: 'Bold symbol', also: 'greek bold' },
      { tex: `\\mathrm{${S}}`, name: 'Upright', also: 'roman units' }, { tex: `\\mathit{${S}}`, name: 'Italic' },
      { tex: `\\mathcal{${S}}`, name: 'Calligraphic', also: 'script' }, { tex: `\\mathbb{${S}}`, name: 'Blackboard', also: 'real numbers set' },
      { tex: `\\mathfrak{${S}}`, name: 'Fraktur' }, { tex: `\\mathsf{${S}}`, name: 'Sans serif' },
      { tex: `\\operatorname{${S}}`, name: 'Operator name', also: 'function' },
    ],
  },
  {
    id: 'func',
    label: 'Functions',
    items: [
      ...cmd('sin cos tan cot sec csc arcsin arccos arctan sinh cosh tanh exp ln log max min sup inf det dim arg gcd Pr deg ker'),
      { tex: `\\log_{${S}}`, name: 'Log base' },
    ],
  },
  {
    id: 'chem',
    label: 'Chemistry & units',
    note: '\\ce needs \\usepackage[version=4]{mhchem}; \\SI, \\si and \\num need \\usepackage{siunitx}.',
    items: [
      { tex: '\\ce{H2O}', name: 'Chemical formula', also: 'mhchem ce molecule' },
      { tex: '\\ce{SO4^2-}', name: 'Ion with charge', also: 'mhchem' },
      { tex: `\\ce{${S} -> ${S}}`, name: 'Reaction', also: 'mhchem arrow' },
      { tex: `\\ce{${S} <=> ${S}}`, name: 'Equilibrium reaction', also: 'mhchem reversible' },
      { tex: `\\ce{${S} ->[${S}] ${S}}`, name: 'Reaction with condition', also: 'mhchem catalyst' },
      { tex: `\\SI{${S}}{${S}}`, name: 'Number with unit', also: 'siunitx quantity' },
      { tex: `\\si{${S}}`, name: 'Unit', also: 'siunitx' },
      { tex: `\\num{${S}}`, name: 'Number', also: 'siunitx' },
      { tex: '^\\circ\\mathrm{C}', name: 'Degrees Celsius', also: 'temperature' },
      { tex: '\\,\\mathrm{nm}', name: 'Nanometre', also: 'unit wavelength' },
      { tex: '\\,\\mu\\mathrm{m}', name: 'Micrometre', also: 'unit micron' },
      { tex: '\\,\\mathrm{eV}', name: 'Electronvolt', also: 'unit energy' },
      { tex: '\\,\\mathrm{K}', name: 'Kelvin', also: 'unit temperature' },
      { tex: '\\,\\text{\\AA}', name: 'Ångström', also: 'unit angstrom' },
    ],
  },
  {
    id: 'ready',
    label: 'Ready-made',
    wide: true,
    items: [
      { tex: 'x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}', name: 'Quadratic formula' },
      { tex: 'E = h\\nu = \\frac{hc}{\\lambda}', name: 'Photon energy', also: 'planck' },
      { tex: 'k = A\\, e^{-E_a / k_B T}', name: 'Arrhenius equation', also: 'rate activation' },
      { tex: 'A = \\varepsilon\\, l\\, c', name: 'Beer–Lambert law', also: 'absorbance' },
      { tex: '2d \\sin\\theta = n\\lambda', name: 'Bragg’s law', also: 'xrd diffraction' },
      { tex: 'D = \\frac{K\\lambda}{\\beta \\cos\\theta}', name: 'Scherrer equation', also: 'crystallite size xrd' },
      { tex: '(\\alpha h\\nu)^{1/n} = B\\,(h\\nu - E_g)', name: 'Tauc relation', also: 'band gap' },
      { tex: 'E = E^\\circ - \\frac{RT}{nF} \\ln Q', name: 'Nernst equation', also: 'electrochemistry' },
      { tex: 'f(x) = \\frac{1}{\\sigma\\sqrt{2\\pi}}\\, e^{-\\frac{(x-\\mu)^2}{2\\sigma^2}}', name: 'Gaussian', also: 'normal distribution' },
      { tex: 'I(\\omega) = \\frac{\\Gamma/2\\pi}{(\\omega - \\omega_0)^2 + (\\Gamma/2)^2}', name: 'Lorentzian', also: 'line shape peak' },
      { tex: 'i\\hbar \\frac{\\partial}{\\partial t}\\Psi = \\hat{H}\\Psi', name: 'Schrödinger equation', also: 'quantum' },
      { tex: '\\hat{f}(\\xi) = \\int_{-\\infty}^{\\infty} f(x)\\, e^{-2\\pi i x \\xi}\\,\\mathrm{d}x', name: 'Fourier transform' },
      { tex: 'R^2 = 1 - \\frac{\\sum_i (y_i - \\hat{y}_i)^2}{\\sum_i (y_i - \\bar{y})^2}', name: 'Coefficient of determination', also: 'r squared fit' },
      { tex: '\\sigma = \\sqrt{\\frac{1}{N-1}\\sum_{i=1}^{N} (x_i - \\bar{x})^2}', name: 'Standard deviation' },
    ],
  },
];

/** Matrix-like environments the builder makes */
export const MATRIX_KINDS = [
  { id: 'pmatrix', label: '( ) matrix' },
  { id: 'bmatrix', label: '[ ] matrix' },
  { id: 'vmatrix', label: '| | determinant' },
  { id: 'matrix', label: 'no brackets' },
  { id: 'cases', label: 'cases { (piecewise)' },
  { id: 'aligned', label: 'aligned lines (=)' },
] as const;

export function matrixTex(kind: string, rows: number, cols: number): string {
  if (kind === 'cases') {
    const lines = Array.from({ length: rows }, () => `${S} & \\text{if } ${S}`);
    return `\\begin{cases}\n  ${lines.join(' \\\\\n  ')}\n\\end{cases}`;
  }
  if (kind === 'aligned') {
    const lines = Array.from({ length: rows }, () => `${S} &= ${S}`);
    return `\\begin{aligned}\n  ${lines.join(' \\\\\n  ')}\n\\end{aligned}`;
  }
  const line = Array.from({ length: cols }, () => S).join(' & ');
  const lines = Array.from({ length: rows }, () => line);
  return `\\begin{${kind}}\n  ${lines.join(' \\\\\n  ')}\n\\end{${kind}}`;
}
