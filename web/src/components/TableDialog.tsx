import { useEffect, useMemo, useRef, useState } from 'react';
import { escapeCell, guessColumns, padRows, parseCells, tableToLatex, type RuleStyle, type TableModel } from '../../../shared/table.ts';
import { Dialog } from './Dialog';
import { Icon } from './Icon';

interface Props {
  /** The table at the cursor; null: a new one */
  start: TableModel | null;
  /** \usepackage{booktabs} is there already */
  hasBooktabs: boolean;
  /** Labels taken, to tell when the new one is among them */
  labels: Set<string>;
  onDone: (latex: string, needsBooktabs: boolean) => void;
  onClose: () => void;
}

const STYLES: [RuleStyle, string][] = [
  ['booktabs', 'Journal style (booktabs)'],
  ['lines', 'Lines above, below and under the heading'],
  ['grid', 'All lines'],
  ['none', 'No lines'],
];
const empty = (rows: number, cols: number) => Array.from({ length: rows }, () => Array<string>(cols).fill(''));
const ALIGN: Record<string, string> = { l: 'Left', c: 'Center', r: 'Right' };

/** A table as a grid: typed, or pasted from Excel, LibreOffice or Google Sheets. */
export function TableDialog({ start, hasBooktabs, labels, onDone, onClose }: Props) {
  const [rows, setRows] = useState(() => start?.rows ?? empty(4, 3));
  const [columns, setColumns] = useState(() => start?.columns ?? ['l', 'l', 'l']);
  const [headers, setHeaders] = useState(start?.headers ?? 1);
  const [rules, setRules] = useState<RuleStyle>(start?.rules ?? 'booktabs');
  const [caption, setCaption] = useState('');
  const [label, setLabel] = useState('tab:');
  const [wide, setWide] = useState(false);
  /** Cells hold LaTeX (a table read from the text does) */
  const [raw, setRaw] = useState(!!start);
  const [touched, setTouched] = useState(!!start);
  const [at, setAt] = useState<[number, number]>([0, 0]);
  const [copied, setCopied] = useState(false);
  const grid = useRef<HTMLTableElement>(null);
  const copyTimer = useRef(0);
  useEffect(() => () => window.clearTimeout(copyTimer.current), []);

  const setCell = (r: number, c: number, v: string) => {
    setRows((old) => old.map((row, i) => (i === r ? row.map((x, j) => (j === c ? v : x)) : row)));
  };
  const focus = (r: number, c: number) => {
    const el = grid.current?.querySelector<HTMLInputElement>(`input[data-cell="${r}:${c}"]`);
    el?.focus();
    el?.select();
  };

  const paste = (e: React.ClipboardEvent, r: number, c: number) => {
    const text = e.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n').replace(/\n$/, '');
    if (!text.includes('\t') && !text.includes('\n')) return; // one cell: the ordinary paste
    e.preventDefault();
    // In a table of LaTeX, a spreadsheet's plain cells (50%, A & B) would break it
    const cells = parseCells(text).map((row) => (raw ? row.map((t) => (/\\[a-zA-Z%&$]|\$[^$]+\$/.test(t) ? t : escapeCell(t))) : row));
    if (!cells.length) return;
    const blank = rows.every((row) => row.every((x) => !x.trim()));
    const next = blank && r === 0 && c === 0 ? cells : rows.map((row) => [...row]);
    if (next !== cells) {
      cells.forEach((row, i) => {
        while (next.length <= r + i) next.push([]);
        row.forEach((v, j) => {
          while (next[r + i].length <= c + j) next[r + i].push('');
          next[r + i][c + j] = v;
        });
      });
    }
    // An empty line in the pasted text makes no row
    const full = padRows(next);
    setRows(full);
    const guess = guessColumns(full, headers);
    setColumns(touched ? full[0].map((_, i) => columns[i] ?? guess[i]) : guess);
  };

  const onKey = (e: React.KeyboardEvent<HTMLInputElement>, r: number, c: number) => {
    const el = e.currentTarget;
    if (e.key === 'Enter' || e.key === 'ArrowDown') {
      e.preventDefault();
      if (r + 1 < rows.length) focus(r + 1, c);
      else if (e.key === 'Enter') {
        setRows((old) => [...old, Array<string>(columns.length).fill('')]);
        window.setTimeout(() => focus(r + 1, c), 0);
      }
    } else if (e.key === 'ArrowUp' && r > 0) {
      e.preventDefault();
      focus(r - 1, c);
    } else if (e.key === 'ArrowRight' && el.selectionStart === el.value.length && el.selectionEnd === el.value.length && c + 1 < columns.length) {
      e.preventDefault();
      focus(r, c + 1);
    } else if (e.key === 'ArrowLeft' && el.selectionStart === 0 && el.selectionEnd === 0 && c > 0) {
      e.preventDefault();
      focus(r, c - 1);
    }
  };

  const [r, c] = [Math.min(at[0], rows.length - 1), Math.min(at[1], columns.length - 1)];
  const addRow = () => setRows((old) => [...old.slice(0, r + 1), Array<string>(columns.length).fill(''), ...old.slice(r + 1)]);
  const addColumn = () => {
    setRows((old) => old.map((row) => [...row.slice(0, c + 1), '', ...row.slice(c + 1)]));
    setColumns((old) => [...old.slice(0, c + 1), 'l', ...old.slice(c + 1)]);
  };
  const removeRow = () => rows.length > 1 && setRows((old) => old.filter((_, i) => i !== r));
  const removeColumn = () => {
    if (columns.length < 2) return;
    setRows((old) => old.map((row) => row.filter((_, i) => i !== c)));
    setColumns((old) => old.filter((_, i) => i !== c));
  };
  const align = (i: number) => {
    setTouched(true);
    setColumns((old) => old.map((x, j) => (j === i ? (x === 'l' ? 'c' : x === 'c' ? 'r' : 'l') : x)));
  };

  const filled = rows.some((row) => row.some((x) => x.trim()));
  const latex = useMemo(() => {
    // Empty rows at the end and empty columns at the right are only room to type in
    let list = rows;
    while (list.length > 1 && list.at(-1)!.every((x) => !x.trim())) list = list.slice(0, -1);
    let width = columns.length;
    if (!start) while (width > 1 && list.every((row) => !row[width - 1].trim())) width--;
    const model: TableModel = { rows: list.map((row) => row.slice(0, width)), columns: columns.slice(0, width), headers: Math.min(headers, list.length - 1), rules };
    return tableToLatex(start ? model : { ...model, float: true, wide, caption: raw ? caption : escapeCell(caption), label: label === 'tab:' ? '' : label }, raw);
  }, [rows, columns, headers, rules, wide, caption, label, raw, start]);
  const taken = !start && labels.has(label.trim());
  useEffect(() => setCopied(false), [latex]);

  return (
    <Dialog
      title={start ? 'Edit table' : 'Insert table'}
      wide
      onClose={onClose}
      footer={
        <>
          <button
            onClick={() =>
              void navigator.clipboard.writeText(latex).then(
                () => {
                  setCopied(true);
                  window.clearTimeout(copyTimer.current);
                  copyTimer.current = window.setTimeout(() => setCopied(false), 2000);
                },
                () => {},
              )
            }
          >
            {copied ? 'Copied' : 'Copy LaTeX'}
          </button>
          <span className="spacer" />
          <button onClick={onClose}>Cancel</button>
          <button className="primary" disabled={!filled} onClick={() => onDone(latex, rules === 'booktabs' && !hasBooktabs)}>
            {start ? 'Update table' : 'Insert table'}
          </button>
        </>
      }
    >
      <div className="table-editor">
        <p className="hint">Copy cells in Excel, LibreOffice or Google Sheets and paste them into the grid. Enter goes down and adds a row at the end.</p>
        <div className="table-tools">
          <button onClick={addRow}>
            <Icon name="plus" size={12} /> Row
          </button>
          <button onClick={addColumn}>
            <Icon name="plus" size={12} /> Column
          </button>
          <button onClick={removeRow} disabled={rows.length < 2} title="Remove the row with the cursor">
            <Icon name="minus" size={12} /> Row
          </button>
          <button onClick={removeColumn} disabled={columns.length < 2} title="Remove the column with the cursor">
            <Icon name="minus" size={12} /> Column
          </button>
          <span className="spacer" />
          <button
            className="link"
            onClick={() => {
              setRows(empty(4, 3));
              setColumns(['l', 'l', 'l']);
              setTouched(false);
              setAt([0, 0]);
              focus(0, 0);
            }}
          >
            Clear
          </button>
        </div>
        <div className="table-grid">
          <table ref={grid}>
            <thead>
              <tr>
                {columns.map((spec, i) => (
                  <th key={i}>
                    <button className="table-align" onClick={() => align(i)} title={ALIGN[spec] ? `${ALIGN[spec]}-aligned: click to change` : `Column type ${spec}: click to change`}>
                      {ALIGN[spec] ?? spec}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, i) => (
                <tr key={i} className={i < headers ? 'head' : ''}>
                  {columns.map((spec, j) => (
                    <td key={j}>
                      <input
                        data-cell={`${i}:${j}`}
                        aria-label={`Row ${i + 1}, column ${j + 1}`}
                        value={row[j] ?? ''}
                        style={{ textAlign: spec === 'r' ? 'right' : spec === 'c' ? 'center' : 'left' }}
                        spellCheck={false}
                        autoFocus={i === 0 && j === 0}
                        onFocus={() => setAt([i, j])}
                        onChange={(e) => setCell(i, j, e.target.value)}
                        onPaste={(e) => paste(e, i, j)}
                        onKeyDown={(e) => onKey(e, i, j)}
                      />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="table-options">
          {!start && (
            <>
              <label className="field">
                <span>Caption</span>
                <input value={caption} onChange={(e) => setCaption(e.target.value)} />
              </label>
              <label className="field">
                <span>Label{taken && <span className="form-error"> is used already</span>}</span>
                <input value={label} spellCheck={false} onChange={(e) => setLabel(e.target.value.replace(/[\s{}\\%#,]/g, ''))} />
              </label>
            </>
          )}
          <label className="field">
            <span>Lines</span>
            <select value={rules} onChange={(e) => setRules(e.target.value as RuleStyle)}>
              {STYLES.map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="table-checks">
          <label>
            <input type="checkbox" checked={headers > 0} onChange={(e) => setHeaders(e.target.checked ? 1 : 0)} /> First row is the heading
          </label>
          <label title="Turn on when you type LaTeX in the cells, such as $\alpha$ or \textbf{…}. Off, characters like % and _ are made safe.">
            <input type="checkbox" checked={raw} onChange={(e) => setRaw(e.target.checked)} /> Cells are LaTeX
          </label>
          {!start && (
            <label title="table*: for two-column journals">
              <input type="checkbox" checked={wide} onChange={(e) => setWide(e.target.checked)} /> Across both columns
            </label>
          )}
        </div>
        {rules === 'booktabs' && !hasBooktabs && <p className="hint">{'\\usepackage{booktabs} is added to the main file for these lines.'}</p>}
        <pre className="table-source">{latex}</pre>
      </div>
    </Dialog>
  );
}
