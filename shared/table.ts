/** Tables: from a spreadsheet's clipboard text to a LaTeX tabular, and back for editing. */
import { groupAt, maskSource, skipSpace, tableRows } from './latexText.ts';

// --- From a spreadsheet ---------------------------------------------------------

/** Rows and cells of text copied from a spreadsheet (tabs) or of CSV text (comma or semicolon). */
export function parseCells(text: string): string[][] {
  const src = text.replace(/\r\n?/g, '\n').replace(/\n+$/, '');
  if (!src) return [];
  const firstLine = src.slice(0, src.indexOf('\n') < 0 ? undefined : src.indexOf('\n'));
  const sep = src.includes('\t') ? '\t' : firstLine.includes(';') ? ';' : firstLine.includes(',') ? ',' : '\t';
  const rows: string[][] = [];
  let row: string[] = [];
  let i = 0;
  for (;;) {
    let cell = '';
    if (src[i] === '"') {
      // Quoted: may hold separators, line breaks and doubled quotes
      let j = i + 1;
      let closed = false;
      while (j < src.length) {
        if (src[j] === '"') {
          if (src[j + 1] !== '"') {
            closed = true;
            break;
          }
          j++;
        }
        cell += src[j++];
      }
      if (closed && (j + 1 >= src.length || src[j + 1] === sep || src[j + 1] === '\n')) i = j + 1;
      else cell = ''; // only a quote mark in ordinary text
    }
    if (!cell) while (i < src.length && src[i] !== sep && src[i] !== '\n') cell += src[i++];
    row.push(cell.replace(/\s*\n\s*/g, ' ').trim());
    if (i >= src.length) break;
    if (src[i] === '\n') {
      rows.push(row);
      row = [];
    }
    i++;
  }
  rows.push(row);
  return padRows(rows);
}

export function padRows(rows: string[][]): string[][] {
  let width = 0;
  for (const r of rows) if (r.length > width) width = r.length;
  return rows.map((r) => [...r, ...Array<string>(width - r.length).fill('')]);
}

const ESCAPE: Record<string, string> = {
  '\\': '\\textbackslash{}', '&': '\\&', '%': '\\%', '#': '\\#', _: '\\_', $: '\\$', '{': '\\{', '}': '\\}', '~': '\\textasciitilde{}', '^': '\\textasciicircum{}',
  '±': '$\\pm$', '×': '$\\times$', '°': '$^\\circ$', '≤': '$\\leq$', '≥': '$\\geq$', '≈': '$\\approx$', '−': '$-$', '→': '$\\rightarrow$', '∞': '$\\infty$', 'µ': '$\\mu$', '²': '$^2$', '³': '$^3$',
  'α': '$\\alpha$', 'β': '$\\beta$', 'γ': '$\\gamma$', 'δ': '$\\delta$', 'ε': '$\\varepsilon$', 'ζ': '$\\zeta$', 'η': '$\\eta$', 'θ': '$\\theta$', 'ι': '$\\iota$', 'κ': '$\\kappa$', 'λ': '$\\lambda$', 'μ': '$\\mu$', 'ν': '$\\nu$', 'ξ': '$\\xi$', 'ο': 'o', 'π': '$\\pi$', 'ρ': '$\\rho$', 'σ': '$\\sigma$', 'τ': '$\\tau$', 'υ': '$\\upsilon$', 'φ': '$\\varphi$', 'χ': '$\\chi$', 'ψ': '$\\psi$', 'ω': '$\\omega$', 'Δ': '$\\Delta$', 'Σ': '$\\Sigma$', 'Ω': '$\\Omega$',
};
const NUMBER = /^[-+−]?(?:\d[\d\s,.]*)(?:[eE][-+−]?\d+)?$/;
export const isNumber = (s: string) => NUMBER.test(s.trim());

/** A cell's plain text as LaTeX; a negative number gets a real minus sign. */
export function escapeCell(s: string): string {
  if (/^[-−]\s?[\d.]/.test(s) && isNumber(s)) return `$-$${s.slice(1).trim()}`;
  return s.replace(/[\\&%#_${}~^±×°≤≥≈−→∞µ²³α-ωΔΣΩ]/g, (c) => ESCAPE[c] ?? c);
}

// --- LaTeX ------------------------------------------------------------------------

export type RuleStyle = 'booktabs' | 'lines' | 'grid' | 'none';

export interface TableModel {
  rows: string[][];
  /** Column specifications: l, c, r, or anything LaTeX takes, such as p{3cm} */
  columns: string[];
  /** Rows at the top that are headings */
  headers: number;
  rules: RuleStyle;
  /** Inside table (with a caption); otherwise only the tabular */
  float?: boolean;
  /** Across both columns of a two-column page */
  wide?: boolean;
  caption?: string;
  label?: string;
}

/** Numbers to the right, everything else to the left */
export function guessColumns(rows: string[][], headers = 1): string[] {
  return (rows[0] ?? []).map((_, c) => {
    const cells = rows.slice(headers).map((r) => r[c]).filter((x) => x.trim());
    return cells.length && cells.filter(isNumber).length > cells.length / 2 ? 'r' : 'l';
  });
}

/** `raw`: cells are LaTeX already */
export function tableToLatex(t: TableModel, raw: boolean): string {
  const cells = t.rows.map((r) => r.map((c) => (raw ? c.trim() : escapeCell(c.trim()))));
  const widths = t.columns.map((_, c) => {
    let w = 0;
    for (const r of cells) {
      const len = (r[c] ?? '').length;
      if (len > w) w = len;
    }
    return Math.min(30, w);
  });
  const line = (r: string[]) => `${t.columns.map((_, c) => (c < t.columns.length - 1 ? (r[c] ?? '').padEnd(widths[c]) : (r[c] ?? ''))).join(' & ')} \\\\`;
  const [top, mid, bottom] = t.rules === 'booktabs' ? ['\\toprule', '\\midrule', '\\bottomrule'] : t.rules === 'none' ? ['', '', ''] : ['\\hline', '\\hline', '\\hline'];
  const body: string[] = [];
  if (top) body.push(top);
  cells.forEach((r, i) => {
    body.push(line(r));
    if (i === cells.length - 1) return;
    if (t.rules === 'grid' || i === t.headers - 1) if (mid) body.push(mid);
  });
  if (bottom) body.push(bottom);
  const spec = t.rules === 'grid' ? `|${t.columns.join('|')}|` : t.columns.join('');
  const tabular = (indent: string) => [`${indent}\\begin{tabular}{${spec}}`, ...body.map((l) => `${indent}\t${l}`), `${indent}\\end{tabular}`].join('\n');
  if (!t.float) return tabular('');
  const env = t.wide ? 'table*' : 'table';
  return [
    `\\begin{${env}}[htbp]`,
    '\t\\centering',
    `\t\\caption{${(t.caption ?? '').trim()}}`,
    ...(t.label?.trim() ? [`\t\\label{${t.label.trim()}}`] : []),
    tabular('\t'),
    `\\end{${env}}`,
  ].join('\n');
}

// --- Reading a table in the text ------------------------------------------------

const RULES = /^(?:\s|\\(?:hline|toprule|midrule|bottomrule)(?![a-zA-Z])(?:\[[^\]]*\])?)*/;

export interface FoundTable {
  /** The tabular's place in the text */
  from: number;
  to: number;
  source: string;
  model: TableModel;
}

/** The simple tabular around a position; a message when there's one that a grid can't hold; else null. */
export function tableAt(text: string, pos: number): FoundTable | string | null {
  const masked = maskSource(text);
  let from = -1;
  let to = -1;
  const re = /\\begin\{(tabular\*?|tabularx|tabulary|longtable|table\*?)\}/g;
  let outer: [number, number] | null = null;
  for (const m of masked.matchAll(re)) {
    if (m.index > pos && !(outer && m.index < outer[1])) break;
    const close = `\\end{${m[1]}}`;
    const e = masked.indexOf(close, m.index);
    if (e < 0) {
      if (m[1] === 'tabular' && pos >= m.index) return 'This table is missing \\end{tabular}. Edit it in the source.';
      continue;
    }
    const end = e + close.length;
    if (m[1].startsWith('table')) outer = pos <= end ? [m.index, end] : null;
    else if ((pos >= m.index && pos <= end) || (outer && m.index > outer[0] && end <= outer[1] && from < 0)) {
      if (m[1] !== 'tabular') return `This table uses ${m[1]}, which the table editor can't change. Edit it in the source.`;
      from = m.index;
      to = end;
    }
  }
  if (from < 0) return null;
  const source = text.slice(from, to);
  const src = masked.slice(from, to);
  if (src !== source) return 'This table has comments in it, which the table editor would lose. Edit it in the source.';
  let at = skipSpace(src, '\\begin{tabular}'.length);
  const opt = groupAt(src, at);
  if (opt && src[at] === '[') at = skipSpace(src, opt.end);
  const spec = groupAt(src, at);
  if (!spec) return null;
  const inner = src.slice(spec.end, src.length - '\\end{tabular}'.length);
  const special = /\\(multicolumn|multirow|cline|cmidrule|rowcolor|cellcolor|addlinespace|begin)(?![a-zA-Z])/.exec(inner);
  if (special) return `This table uses \\${special[1]}, which the table editor can't keep. Edit it in the source.`;
  const columns = splitColumns(spec.body);
  if (!columns) return `The table editor can't read this table's columns ({${spec.body}}). Edit it in the source.`;

  const rows = tableRows(inner);
  const cells: string[][] = [];
  let rules = 0;
  let booktabs = false;
  let headers = 0;
  for (const r of rows) {
    const lead = RULES.exec(r.cells[0])![0];
    if (lead.trim()) {
      booktabs ||= lead.includes('rule');
      rules++;
      if (cells.length && !headers) headers = cells.length;
    }
    const list = [r.cells[0].slice(lead.length), ...r.cells.slice(1)].map((c) => c.replace(/\s+/g, ' ').trim());
    if (!r.end && list.length === 1 && !list[0]) continue; // the rule after the last row
    if (/^\[[^\]]+\]$/.test(r.end.replace(/^\\\\\*?/, '')) || list.some((c) => /\\(?:hline|toprule|midrule|bottomrule)/.test(c))) return "This table has spacing or rules inside its rows, which the table editor can't keep. Edit it in the source.";
    cells.push(list);
  }
  if (!cells.length) return null;
  if (headers >= cells.length) headers = 0;
  const grid = padRows([...cells, Array<string>(columns.length).fill('')]).slice(0, -1);
  while (columns.length < grid[0].length) columns.push('l');
  const style: RuleStyle = booktabs ? 'booktabs' : !rules ? 'none' : spec.body.includes('|') && rules >= cells.length ? 'grid' : 'lines';
  return { from, to, source, model: { rows: grid, columns, headers, rules: style } };
}

/** "l|c@{}p{3cm}" → one specification per column; vertical lines go (the style draws them). */
function splitColumns(spec: string): string[] | null {
  const out: string[] = [];
  let lead = '';
  let i = 0;
  while (i < spec.length) {
    const c = spec[i];
    if (/[\s|]/.test(c)) i++;
    else if (/[@!><]/.test(c)) {
      const g = groupAt(spec, i + 1);
      if (!g) return null;
      const s = spec.slice(i, g.end);
      if (c === '<' || (c !== '>' && !spec.slice(g.end).trim())) {
        if (!out.length) return null;
        out[out.length - 1] += s;
      } else lead += s;
      i = g.end;
    } else if (/[pmbwWDS]/.test(c)) {
      let end = i + 1;
      for (let g = groupAt(spec, end); g; g = groupAt(spec, end)) end = g.end;
      out.push(lead + spec.slice(i, end));
      lead = '';
      i = end;
    } else if (/[lcr]/.test(c)) {
      out.push(lead + c);
      lead = '';
      i++;
    } else return null; // *{3}{c} and columns the paper defines
  }
  return out.length && !lead ? out : null;
}
