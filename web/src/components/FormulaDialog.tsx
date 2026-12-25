import katex from 'katex';
import 'katex/contrib/mhchem';
import 'katex/dist/katex.min.css';
import { useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { SLOT, buildFormula, nextSlot, previewTex, type FormulaMode, type FormulaStart } from '../lib/formula';
import { MATRIX_KINDS, PALETTE, matrixTex, type PaletteItem } from '../lib/formulaPalette';
import { keys } from '../lib/platform';
import { Dialog } from './Dialog';

interface Props {
  start: FormulaStart;
  /** Editing a formula already in the document (else inserting a new one) */
  editing: boolean;
  macros: Record<string, string>;
  onDone: (text: string, block: boolean) => void;
  onClose: () => void;
}

const MODE_KEY = 'syntex.formulaMode';
const MATRIX_TAB = 'matrix';

/** Palette buttons render once per formula */
const rendered = new Map<string, string>();
function glyph(tex: string): string {
  let html = rendered.get(tex);
  if (html === undefined) {
    try {
      html = katex.renderToString(tex, { throwOnError: true, strict: false, macros: { '\\SI': '#1\\,\\mathrm{#2}', '\\si': '\\mathrm{#1}', '\\num': '#1' } });
    } catch {
      html = '';
    }
    rendered.set(tex, html);
  }
  return html;
}

export const lastFormulaMode = (): FormulaMode => {
  const m = localStorage.getItem(MODE_KEY);
  return m === 'inline' || m === 'display' || m === 'equation' || m === 'align' ? m : 'inline';
};

export function FormulaDialog({ start, editing, macros, onDone, onClose }: Props) {
  const [body, setBody] = useState(start.body);
  const [mode, setMode] = useState<FormulaMode>(start.mode);
  const [label, setLabel] = useState(start.label);
  const [tab, setTab] = useState('struct');
  const [search, setSearch] = useState('');
  const [matrix, setMatrix] = useState({ kind: 'pmatrix', rows: 2, cols: 2 });
  const [slotWarning, setSlotWarning] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const lastGood = useRef('');

  // Live preview: the last formula that rendered stays (dimmed) while the current one has an error
  const preview = useMemo(() => {
    if (!body.trim()) return { html: '', error: '', stale: false };
    const { tex, display } = previewTex(body, mode, start.env);
    try {
      const html = katex.renderToString(tex, { displayMode: display, throwOnError: true, strict: false, macros: { ...macros } });
      lastGood.current = html;
      return { html, error: '', stale: false };
    } catch (e) {
      return { html: lastGood.current, error: (e as Error).message.replace(/^KaTeX parse error: /, ''), stale: true };
    }
  }, [body, mode, start.env, macros]);

  /** Puts a palette item at the cursor; selected text goes into its first slot, then the next slot is selected. */
  const put = (tex: string) => {
    const ta = area.current!;
    ta.focus();
    const a = ta.selectionStart;
    const b = ta.selectionEnd;
    const selected = ta.value.slice(a, b);
    let text = selected && tex.includes(SLOT) ? tex.replace(SLOT, () => selected) : tex;
    // A command directly followed by letters would merge with them (\pi + r → \pir)
    if (/\\[a-zA-Z]+$/.test(ta.value.slice(0, a)) && /^[a-zA-Z]/.test(text)) text = ' ' + text;
    if (/\\[a-zA-Z]+$/.test(text) && /^[a-zA-Z]/.test(ta.value.slice(b))) text += ' ';
    // insertText keeps the text box's own undo (Ctrl+Z) working
    if (!document.execCommand('insertText', false, text)) {
      ta.setRangeText(text, a, b, 'end');
      setBody(ta.value);
    }
    const slot = ta.value.indexOf(SLOT, a);
    if (slot >= 0 && slot < a + text.length) ta.setSelectionRange(slot, slot + SLOT.length);
    setSlotWarning(false);
  };

  const done = () => {
    if (!body.trim()) return;
    if (body.includes(SLOT) && !slotWarning) {
      setSlotWarning(true);
      const i = nextSlot(body, 0);
      if (i !== null) {
        area.current?.focus();
        area.current?.setSelectionRange(i, i + SLOT.length);
      }
      return;
    }
    if (!editing && mode !== 'keep') localStorage.setItem(MODE_KEY, mode);
    onDone(buildFormula(body, mode, mode === 'equation' ? label : '', start), mode !== 'inline');
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      done();
      return;
    }
    if (e.key === 'Tab') {
      const ta = e.currentTarget;
      const i = nextSlot(ta.value, e.shiftKey ? ta.selectionStart : ta.selectionEnd, e.shiftKey);
      if (i === null) return; // no slots: Tab moves on as usual
      e.preventDefault();
      ta.setSelectionRange(i, i + SLOT.length);
    }
  };

  const q = search.trim().toLowerCase();
  const found: PaletteItem[] | null = q
    ? PALETTE.flatMap((g) => g.items).filter((it) => `${it.name} ${it.also ?? ''} ${it.tex}`.toLowerCase().includes(q))
    : null;
  const group = PALETTE.find((g) => g.id === tab);
  const items = found ?? group?.items ?? [];
  const wide = found ? false : !!group?.wide;
  const slots = body.split(SLOT).length - 1;

  const modes: { id: FormulaMode; label: string; hint: string }[] = [
    { id: 'inline', label: 'In text', hint: '$ … $ inside a sentence' },
    { id: 'display', label: 'Display', hint: '\\[ … \\] on its own line, without a number' },
    { id: 'equation', label: 'Numbered', hint: 'equation environment: numbered, can be referenced with \\ref' },
    { id: 'align', label: 'Aligned lines', hint: 'align environment: several lines lined up at &, each ending with \\\\' },
  ];
  if (start.mode === 'keep' && start.env) modes.push({ id: 'keep', label: `Keep ${start.env}`, hint: `stays a ${start.env} environment` });

  return (
    <Dialog
      title={editing ? 'Edit formula' : 'Insert formula'}
      onClose={onClose}
      wide
      footer={
        <>
          <span className="footer-note">
            {slotWarning
              ? `${slots} empty ${slots === 1 ? 'slot (□) is' : 'slots (□) are'} still in the formula.`
              : keys('Ctrl+Enter inserts · Tab jumps to the next □ · Ctrl+Z undoes in the box')}
          </span>
          <button onClick={() => void navigator.clipboard?.writeText(buildFormula(body, mode, mode === 'equation' ? label : '', start)).catch(() => {})} disabled={!body.trim()} title="Copy the LaTeX of this formula">
            Copy LaTeX
          </button>
          <button onClick={onClose}>Cancel</button>
          <button className="primary" onClick={done} disabled={!body.trim()}>
            {slotWarning ? (editing ? 'Update anyway' : 'Insert anyway') : editing ? 'Update formula' : 'Insert formula'}
          </button>
        </>
      }
    >
      <div className="formula">
        <div className={`formula-preview${mode === 'inline' ? ' inline' : ''}`}>
          {preview.html ? (
            <div className={preview.stale ? 'stale' : ''} dangerouslySetInnerHTML={{ __html: preview.html }} />
          ) : (
            <span className="muted">The formula appears here as you type or pick symbols below.</span>
          )}
        </div>
        <p className="formula-error" aria-live="polite">{preview.error}</p>

        <div className="formula-main">
          <div className="formula-edit">
            <div className="formula-modes" role="radiogroup" aria-label="How it appears in the paper">
              {modes.map((m) => (
                <button key={m.id} role="radio" aria-checked={mode === m.id} className={mode === m.id ? 'on' : ''} title={m.hint} onClick={() => setMode(m.id)}>
                  {m.label}
                </button>
              ))}
            </div>
            <textarea
              ref={area}
              className="formula-code"
              value={body}
              autoFocus
              spellCheck={false}
              placeholder={'e.g. E = mc^2   or   \\frac{a}{b}\n\nType LaTeX here, or pick from the palette.'}
              aria-label="Formula (LaTeX)"
              onChange={(e) => {
                setBody(e.target.value);
                setSlotWarning(false);
              }}
              onKeyDown={onKeyDown}
            />
            {mode === 'equation' && (
              <label className="formula-label">
                <span>Label</span>
                <input value={label} placeholder="eq:name (optional, for \ref and \eqref)" spellCheck={false} onChange={(e) => setLabel(e.target.value.replace(/[\s{}]/g, ''))} />
              </label>
            )}
            {mode === 'align' && <p className="hint">Line up the lines with &amp; (usually before =) and end each line but the last with \\.</p>}
          </div>

          <div className="formula-palette">
            <input className="palette-search" type="search" value={search} placeholder="Search symbols: alpha, arrow, integral…" onChange={(e) => setSearch(e.target.value)} aria-label="Search symbols" />
            {!q && (
              <div className="palette-tabs" role="tablist">
                {[...PALETTE.map((g) => ({ id: g.id, label: g.label })), { id: MATRIX_TAB, label: 'Matrix' }].map((g) => (
                  <button key={g.id} role="tab" aria-selected={tab === g.id} className={tab === g.id ? 'on' : ''} onClick={() => setTab(g.id)}>
                    {g.label}
                  </button>
                ))}
              </div>
            )}
            {!q && tab === MATRIX_TAB ? (
              <div className="matrix-builder">
                <label>
                  <span>Kind</span>
                  <select value={matrix.kind} onChange={(e) => setMatrix({ ...matrix, kind: e.target.value })}>
                    {MATRIX_KINDS.map((k) => (
                      <option key={k.id} value={k.id}>
                        {k.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  <span>Rows</span>
                  <input type="number" min={1} max={12} value={matrix.rows} onChange={(e) => setMatrix({ ...matrix, rows: Math.max(1, Math.min(12, +e.target.value || 1)) })} />
                </label>
                {matrix.kind !== 'cases' && matrix.kind !== 'aligned' && (
                  <label>
                    <span>Columns</span>
                    <input type="number" min={1} max={12} value={matrix.cols} onChange={(e) => setMatrix({ ...matrix, cols: Math.max(1, Math.min(12, +e.target.value || 1)) })} />
                  </label>
                )}
                <div className="matrix-sample" dangerouslySetInnerHTML={{ __html: glyph(matrixTex(matrix.kind, Math.min(matrix.rows, 4), Math.min(matrix.cols, 4))) }} />
                <button className="primary" onClick={() => put(matrixTex(matrix.kind, matrix.rows, matrix.cols))}>
                  Insert {matrix.kind === 'cases' ? 'cases' : matrix.kind === 'aligned' ? 'lines' : `${matrix.rows}×${matrix.cols} matrix`}
                </button>
              </div>
            ) : (
              <>
                <div className={`palette-grid${wide ? ' wide' : ''}`}>
                  {items.map((it) => (
                    <button key={it.tex} className="palette-item" title={`${it.name}\n${it.tex.replaceAll(SLOT, '□')}`} onClick={() => put(it.tex)}>
                      <span dangerouslySetInnerHTML={{ __html: glyph(it.show ?? it.tex) || it.name }} />
                    </button>
                  ))}
                  {found && !found.length && <p className="muted">Nothing found. Try another word, or type the command in the box.</p>}
                </div>
                {!q && group?.note && <p className="hint palette-note">{group.note}</p>}
              </>
            )}
          </div>
        </div>
      </div>
    </Dialog>
  );
}
