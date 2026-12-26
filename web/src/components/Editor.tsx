import { memo, useEffect, useImperativeHandle, useRef, type Ref } from 'react';
import { basicSetup } from 'codemirror';
import { type ChangeSpec, Compartment, EditorState, Prec, StateEffect, StateField, Transaction } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, keymap, type DecorationSet } from '@codemirror/view';
import { textEdits } from '../../../shared/merge.ts';
import { indentWithTab } from '@codemirror/commands';
import { StreamLanguage } from '@codemirror/language';
import { stex } from '@codemirror/legacy-modes/mode/stex';
import { lintGutter, setDiagnostics, type Diagnostic as CmDiagnostic } from '@codemirror/lint';
import type { Diagnostic } from '../api';
import { latexHighlight, hideComments } from '../lib/comments';
import { latexCompletionSource, type CompletionData } from '../lib/completions';
import { macrosFor, mathPreview, mathSourceAt, type MathSource } from '../lib/mathPreview';
import { canChooseLanguages, misspelledAt, spelling } from '../lib/spelling';

export interface EditorHandle {
  /** Changes a document's text from outside, as one step that Ctrl+Z undoes; the cursor stays where it is. */
  setText(docId: string, text: string): void;
  /**
   * Applies text that changed elsewhere (Google Drive, another program) as small changes, so the
   * cursor stays where it is. It isn't added to undo (Ctrl+Z undoes only your own typing) and
   * doesn't call onChange.
   */
  applyRemote(docId: string, text: string): void;
  /** Inserts text at the cursor in the open document; `block`: on lines of its own. */
  /** `below`: under the cursor's line, for a table or figure, which has no place inside a sentence */
  insert(text: string, block?: boolean | 'below'): void;
  /** The formula around the cursor, as written; null when the cursor isn't in one. */
  getMath(): (MathSource & { docId: string }) | null;
  /** Macros for previewing formulas of the open document (its \newcommand …) */
  previewMacros(): Record<string, string>;
  /** Forgets a document's stored state (for deleted/renamed files). */
  forget(docId: string): void;
  /** The selection in the open document; if empty, the paragraph at the cursor. */
  getSelection(): TextSelection | null;
  /** Replaces a range; if the text there isn't what's expected, searches for it. Returns whether it succeeded. */
  /** `block`: the new text goes on lines of its own (a display formula taken out of a sentence) */
  replaceRange(docId: string, from: number, to: number, expected: string, text: string, block?: boolean): boolean;
  /**
   * Applies line edits in one transaction (undone in one step).
   * Returns false if the document was never opened in the editor.
   */
  applyLineEdits(docId: string, edits: LineEdit[]): boolean;
  /** The cursor's line in the open document (1-based). */
  getCursorLine(): { docId: string; line: number } | null;
  /** The open document's text and cursor. */
  getDocument(): { docId: string; text: string; pos: number } | null;
  /** The misspelled word at the cursor with suggestions (desktop app, with spell checking on). */
  getMisspelled(): { from: number; to: number; word: string; suggestions: string[]; docId: string } | null;
  /** Cut, copy, paste or select all in the open document (the right-click menu); false if it couldn't. */
  edit(command: 'cut' | 'copy' | 'paste' | 'selectAll'): Promise<boolean>;
}

export interface TextSelection {
  docId: string;
  from: number;
  to: number;
  /** Lines of from and to (1-based) */
  fromLine: number;
  toLine: number;
  /** Nothing was selected, so this is the paragraph at the cursor */
  paragraph: boolean;
  text: string;
  before: string;
  after: string;
}

export interface LineEdit {
  startLine: number;
  endLine: number;
  original: string;
  replacement: string;
}

/** Applies line edits to a text; returns null if bounds are invalid, overlapping, or original lines don't match. */
export function applyLineEditsToText(text: string, edits: LineEdit[]): string | null {
  const lines = text.split('\n');
  const sorted = [...edits].sort((a, b) => a.startLine - b.startLine);
  let prevEnd = 0;
  for (const e of sorted) {
    if (!Number.isInteger(e.startLine) || !Number.isInteger(e.endLine) || e.startLine < 1 || e.endLine < e.startLine || e.endLine > lines.length) {
      return null;
    }
    if (e.startLine <= prevEnd) return null;
    prevEnd = e.endLine;
  }
  for (let i = sorted.length - 1; i >= 0; i--) {
    const e = sorted[i];
    if (lines.slice(e.startLine - 1, e.endLine).join('\n') !== e.original) return null;
    lines.splice(e.startLine - 1, e.endLine - e.startLine + 1, ...e.replacement.split('\n'));
  }
  return lines.join('\n');
}

interface Props {
  ref?: Ref<EditorHandle>;
  /** Key that uniquely identifies the document (project + path). When it changes, the editor switches to that document. */
  docId: string | null;
  /** Loaded content for docId; used when the editor first opens that document. */
  content: string | null;
  diagnostics: Diagnostic[];
  /**
   * The compile the diagnostics come from. A document's markers are placed once per compile: after
   * that they move with the text, while the diagnostics' line numbers stay those of the compiled text.
   */
  compile: unknown;
  /** Where to jump; with `from` and `to` that text is selected, otherwise the line is shown */
  reveal: { line: number; nonce: number; from?: number; to?: number } | null;
  onChange: (text: string) => void;
  getCompletionData: () => CompletionData;
  /** Ctrl+Shift+A: writing assistant */
  onAssist?: () => void;
  /** Ctrl+Shift+M: the formula editor */
  onFormula?: () => void;
  /** Alt+Enter: show the cursor position in the PDF */
  onSyncToPdf?: () => void;
  /** Collapse comment lines and end-of-line comments (the text itself is unchanged) */
  hideComments?: boolean;
  /** Clicking a hidden-comment marker */
  onShowComments?: () => void;
  /** Co-authors' lines in this document ("Ayşe is here"); not real cursors */
  peers?: PeerMark[];
  /** The cursor moved to another line (1-based) */
  onCursorLine?: (line: number) => void;
  /** Every move of the cursor */
  onCursor?: (pos: number) => void;
  /** Right-click in the text, at these screen coordinates (the cursor has moved there if it was outside the selection) */
  onContextMenu?: (x: number, y: number) => void;
  /** Notes on this document's text, highlighted */
  notes?: NoteMark[];
  onNoteClick?: (id: string) => void;
  /** A picture was pasted (no text with it) */
  onPasteImage?: (image: Blob) => void;
  /** Check the spelling */
  spell?: boolean;
}

export interface NoteMark {
  id: string;
  from: number;
  to: number;
  active: boolean;
}

export interface PeerMark {
  line: number;
  name: string;
  color: string;
}

class PeerLabel extends WidgetType {
  constructor(readonly name: string, readonly color: string) {
    super();
  }
  eq(other: PeerLabel) {
    return other.name === this.name && other.color === this.color;
  }
  toDOM() {
    const el = document.createElement('span');
    el.className = 'cm-peer-label';
    el.textContent = this.name;
    el.style.background = this.color;
    el.title = `${this.name} is working on this line`;
    return el;
  }
}

/** Marks for co-authors' lines; mapped through edits until the next update. */
const setPeers = StateEffect.define<PeerMark[]>();
const peersField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    deco = deco.map(tr.changes);
    for (const e of tr.effects) {
      if (!e.is(setPeers)) continue;
      const doc = tr.state.doc;
      const marks = e.value
        .filter((p) => p.line >= 1 && p.line <= doc.lines)
        .sort((a, b) => a.line - b.line)
        .flatMap((p) => {
          const line = doc.line(p.line);
          return [
            Decoration.line({ attributes: { class: 'cm-peer-line', style: `--peer: ${p.color}` } }).range(line.from),
            Decoration.widget({ widget: new PeerLabel(p.name, p.color), side: 1 }).range(line.to),
          ];
        });
      deco = Decoration.set(marks, true);
    }
    return deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

/** Text that has a note; mapped through edits until the next update. */
const setNotes = StateEffect.define<NoteMark[]>();
const notesField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    deco = deco.map(tr.changes);
    for (const e of tr.effects) {
      if (!e.is(setNotes)) continue;
      const max = tr.state.doc.length;
      deco = Decoration.set(
        e.value
          .filter((n) => n.from < n.to && n.to <= max)
          .map((n) => Decoration.mark({ class: `cm-note${n.active ? ' cm-note-active' : ''}`, attributes: { 'data-note': n.id } }).range(n.from, n.to)),
        true,
      );
    }
    return deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

const imageIn = (types: readonly string[]) => types.find((t) => t.startsWith('image/'));

/** CodeMirror changes for the edits that turn `from` into `to`. */
function remoteChanges(from: string, to: string): ChangeSpec[] {
  return textEdits(from, to).map((e) => ({ from: e.from, to: e.to, insert: e.insert }));
}
const remoteTx = [Transaction.addToHistory.of(false), Transaction.remote.of(true)];
/** Programmatic setText: stays undoable via Ctrl+Z, but doesn't trigger onChange. */
const silentTx = [Transaction.remote.of(true)];

const texLanguage = StreamLanguage.define(stex);

/** Briefly highlights the target line (error line, line reached from the PDF). */
const flashLine = StateEffect.define<number | null>();
const flashField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    deco = deco.map(tr.changes);
    for (const e of tr.effects) {
      if (e.is(flashLine)) {
        deco = e.value === null ? Decoration.none : Decoration.set([Decoration.line({ class: 'cm-flash-line' }).range(e.value)]);
      }
    }
    return deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

const theme = EditorView.theme({
  '.cm-scroller': { fontFamily: "'JetBrains Mono', 'Fira Code', ui-monospace, 'Cascadia Mono', Consolas, monospace", lineHeight: '1.6' },
  '.cm-content': { padding: '12px 0' },
  // Colours from the interface theme (CSS variables), so the editor follows it
  '&, .cm-content': { color: 'var(--text)', caretColor: 'var(--text)' },
  '&': { height: '100%', fontSize: '14px', background: 'var(--panel)' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--text)' },
  '.cm-gutters': { background: 'var(--panel)', color: 'var(--muted)', borderRight: '1px solid var(--line-soft)' },
  '.cm-activeLine': { background: 'var(--active-line)' },
  '.cm-activeLineGutter': { background: 'var(--active-line)', color: 'var(--text)' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
    background: 'var(--selection) !important',
  },
  '.cm-selectionMatch': { background: 'color-mix(in srgb, var(--accent) 18%, transparent)' },
  '&.cm-focused .cm-matchingBracket': { background: 'color-mix(in srgb, var(--ok) 25%, transparent)', outline: 'none' },
  '.cm-foldPlaceholder': { background: 'var(--hover)', border: '1px solid var(--border)', color: 'var(--muted)' },
  '.cm-tooltip': { background: 'var(--raised)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: '8px', boxShadow: 'var(--shadow-lg)' },
  '.cm-tooltip-autocomplete ul li[aria-selected]': { background: 'var(--accent)', color: 'var(--on-accent)' },
  '.cm-completionDetail': { color: 'var(--muted)' },
  '.cm-panels': { background: 'var(--panel)', color: 'var(--text)' },
  '.cm-panels.cm-panels-top': { borderBottom: '1px solid var(--border)' },
  '.cm-panels.cm-panels-bottom': { borderTop: '1px solid var(--border)' },
  '.cm-textfield': { background: 'var(--bg)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: '6px' },
  '.cm-button': { backgroundImage: 'none', background: 'var(--raised)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: '6px' },
  '.cm-searchMatch': { background: 'color-mix(in srgb, var(--warn) 30%, transparent)', outline: 'none' },
});

/** Documents whose state (undo history, cursor) is kept; the ones not opened for longest go first. */
const MAX_STATES = 40;

export const Editor = memo(function Editor({ ref, docId, content, diagnostics, compile, reveal, onChange, getCompletionData, onAssist, onFormula, onSyncToPdf, hideComments: hide = false, onShowComments, peers, onCursorLine, onCursor, onContextMenu, notes, onNoteClick, onPasteImage, spell = false }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  // Each document's own state (undo history, cursor) is kept when switching files.
  const states = useRef(new Map<string, EditorState>());
  const current = useRef<string | null>(null);
  /** The compile whose markers each document shows */
  const marked = useRef(new Map<string, unknown>());
  /** The last jump made, so opening another document doesn't repeat it there */
  const revealed = useRef<number | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const dataRef = useRef(getCompletionData);
  dataRef.current = getCompletionData;
  const assistRef = useRef(onAssist);
  assistRef.current = onAssist;
  const formulaRef = useRef(onFormula);
  formulaRef.current = onFormula;
  const syncRef = useRef(onSyncToPdf);
  syncRef.current = onSyncToPdf;
  // The source function must be created once: CodeMirror matches results by the source's identity,
  // and a new function on every query makes results count as stale and get dropped.
  const completionSource = useRef(latexCompletionSource(() => dataRef.current())).current;
  const showRef = useRef(onShowComments);
  showRef.current = onShowComments;
  const cursorRef = useRef(onCursorLine);
  cursorRef.current = onCursorLine;
  const posRef = useRef(onCursor);
  posRef.current = onCursor;
  const menuRef = useRef(onContextMenu);
  menuRef.current = onContextMenu;
  const noteRef = useRef(onNoteClick);
  noteRef.current = onNoteClick;
  const imageRef = useRef(onPasteImage);
  imageRef.current = onPasteImage;
  const spellSlot = useRef(new Compartment()).current;
  const spellRef = useRef(spell);
  spellRef.current = spell;
  const lastLine = useRef(0);
  // One compartment and extension for all documents; switching files re-applies the current setting.
  const commentsSlot = useRef(new Compartment()).current;
  const hiddenComments = useRef(hideComments(() => showRef.current?.())).current;
  const hideRef = useRef(hide);
  hideRef.current = hide;

  const flashTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    const v = new EditorView({ parent: host.current! });
    view.current = v;
    return () => {
      window.clearTimeout(flashTimer.current);
      flashTimer.current = undefined;
      view.current = null;
      v.destroy();
    };
  }, []);

  useImperativeHandle(ref, () => ({
    setText(id, text) {
      const v = view.current;
      if (v && current.current === id) {
        v.dispatch({ changes: remoteChanges(v.state.doc.toString(), text), annotations: silentTx });
        return;
      }
      const saved = states.current.get(id);
      if (saved) states.current.set(id, saved.update({ changes: remoteChanges(saved.doc.toString(), text), annotations: silentTx }).state);
    },
    applyRemote(id, text) {
      const v = view.current;
      if (v && current.current === id) {
        v.dispatch({ changes: remoteChanges(v.state.doc.toString(), text), annotations: remoteTx });
        return;
      }
      const saved = states.current.get(id);
      if (saved) states.current.set(id, saved.update({ changes: remoteChanges(saved.doc.toString(), text), annotations: remoteTx }).state);
    },
    insert(text, block) {
      const v = view.current;
      if (!v || !current.current) return;
      let { from, to } = v.state.selection.main;
      // If the cursor is in the preamble (before \begin{document}), put the text at the end of the body, before the bibliography.
      const doc = v.state.doc.toString();
      const BEGIN = '\\begin{document}';
      const begin = doc.indexOf(BEGIN);
      if (begin >= 0 && from < begin + BEGIN.length) {
        const ends = ['\\bibliographystyle', '\\bibliography{', '\\printbibliography', '\\end{document}']
          .map((s) => doc.indexOf(s, begin))
          .filter((i) => i >= 0);
        const at = ends.length ? Math.min(...ends) : doc.length;
        from = to = v.state.doc.lineAt(at).from;
        if (!text.endsWith('\n')) text += '\n';
        text += '\n';
      } else if (block) {
        const line = v.state.doc.lineAt(to);
        if (block === 'below' && line.text.trim()) from = to = line.to;
        // A display formula or a figure goes on lines of its own
        if (from > 0 && v.state.sliceDoc(from - 1, from) !== '\n') text = '\n' + text;
        if (to < v.state.doc.length && v.state.sliceDoc(to, to + 1) !== '\n') text += '\n';
      }
      v.dispatch({
        changes: { from, to, insert: text },
        // Leave the cursor at the end of the inserted block (before trailing blank lines)
        selection: { anchor: from + text.trimEnd().length },
        scrollIntoView: true,
      });
      v.focus();
    },
    getMath() {
      const v = view.current;
      if (!v || !current.current) return null;
      const m = mathSourceAt(v.state);
      return m && { ...m, docId: current.current };
    },
    previewMacros() {
      const v = view.current;
      return v ? { ...macrosFor(v.state) } : {};
    },
    forget(id) {
      states.current.delete(id);
      marked.current.delete(id);
      if (current.current === id) current.current = null;
    },
    getSelection() {
      const v = view.current;
      if (!v || !current.current) return null;
      const doc = v.state.doc;
      let { from, to } = v.state.selection.main;
      const paragraph = from === to;
      if (paragraph) {
        // Select the paragraph bounded by blank lines
        let first = doc.lineAt(from).number;
        let last = first;
        // Blank lines and structural lines (\begin, \end, \section, \label, comments) bound a paragraph
        const STRUCT = /^\s*(\\(begin|end)\{[^}]*\}(\[[^\]]*\])?|\\(chapter|section|subsection|subsubsection|paragraph)\*?\{.*\}(\s*\\label\{[^}]*\})?|\\label\{[^}]*\}|\\maketitle|\\centering|%.*)\s*$/;
        const blank = (n: number) => !doc.line(n).text.trim() || STRUCT.test(doc.line(n).text);
        if (blank(first)) return null;
        while (first > 1 && !blank(first - 1)) first--;
        while (last < doc.lines && !blank(last + 1)) last++;
        from = doc.line(first).from;
        to = doc.line(last).to;
      }
      return {
        docId: current.current,
        from,
        to,
        fromLine: doc.lineAt(from).number,
        toLine: doc.lineAt(to).number,
        paragraph,
        text: doc.sliceString(from, to),
        before: doc.sliceString(Math.max(0, from - 3000), from),
        after: doc.sliceString(to, Math.min(doc.length, to + 3000)),
      };
    },
    replaceRange(id, from, to, expected, text, block) {
      const v = view.current;
      if (!v || current.current !== id) return false;
      const doc = v.state.doc;
      if (to > doc.length || doc.sliceString(from, to) !== expected) {
        const all = doc.toString();
        const at = all.indexOf(expected);
        if (at < 0 || all.indexOf(expected, at + 1) >= 0) return false;
        from = at;
        to = at + expected.length;
      }
      if (block) {
        // Spaces next to it become the line breaks
        const before = /[ \t]*$/.exec(doc.sliceString(Math.max(0, from - 200), from))![0].length;
        const after = /^[ \t]*/.exec(doc.sliceString(to, to + 200))![0].length;
        if (from - before > 0 && doc.sliceString(from - before - 1, from - before) !== '\n') {
          from -= before;
          text = '\n' + text;
        }
        if (to + after < doc.length && doc.sliceString(to + after, to + after + 1) !== '\n') {
          to += after;
          text += '\n';
        }
      }
      v.dispatch({
        changes: { from, to, insert: text },
        selection: { anchor: from, head: from + text.length },
        scrollIntoView: true,
      });
      v.focus();
      return true;
    },
    async edit(command) {
      const v = view.current;
      const origDocId = current.current;
      if (!v || !origDocId) return false;
      v.focus();
      if (command === 'selectAll') {
        v.dispatch({ selection: { anchor: 0, head: v.state.doc.length } });
        return true;
      }
      try {
        if (command === 'paste') {
          if (imageRef.current && navigator.clipboard.read) {
            for (const item of await navigator.clipboard.read().catch(() => [])) {
              if (view.current !== v || current.current !== origDocId) return false;
              const type = imageIn(item.types);
              if (!type || item.types.includes('text/plain')) continue;
              const blob = await item.getType(type);
              if (view.current !== v || current.current !== origDocId) return false;
              imageRef.current(blob);
              return true;
            }
          }
          const text = await navigator.clipboard.readText();
          if (view.current !== v || current.current !== origDocId) return false;
          v.dispatch({ ...v.state.replaceSelection(text), userEvent: 'input.paste', scrollIntoView: true });
          return true;
        }
        const origDoc = v.state.doc;
        const { from, to } = v.state.selection.main;
        if (from === to) return false;
        await navigator.clipboard.writeText(origDoc.sliceString(from, to));
        if (command === 'cut') {
          if (view.current !== v || current.current !== origDocId || v.state.doc !== origDoc) return false;
          v.dispatch({ changes: { from, to }, userEvent: 'delete.cut', scrollIntoView: true });
        }
        return true;
      } catch {
        return false; // the clipboard was refused (the browser may ask for permission)
      }
    },
    getDocument() {
      const v = view.current;
      return v && current.current ? { docId: current.current, text: v.state.doc.toString(), pos: v.state.selection.main.head } : null;
    },
    getMisspelled() {
      const v = view.current;
      if (!v || !current.current || !spellRef.current) return null;
      const { from, to } = v.state.selection.main;
      const hit = misspelledAt(v, from);
      return hit && to <= hit.to ? { ...hit, docId: current.current } : null;
    },
    getCursorLine() {
      const v = view.current;
      if (!v || !current.current) return null;
      return { docId: current.current, line: v.state.doc.lineAt(v.state.selection.main.head).number };
    },
    applyLineEdits(id, edits) {
      const v = view.current;
      const state = current.current === id && v ? v.state : states.current.get(id);
      if (!state) return false;
      const doc = state.doc;
      const sorted = [...edits].sort((a, b) => a.startLine - b.startLine);
      let prevEnd = 0;
      const changes = [];
      for (const e of sorted) {
        if (!Number.isInteger(e.startLine) || !Number.isInteger(e.endLine) || e.startLine < 1 || e.endLine < e.startLine || e.endLine > doc.lines) {
          return false;
        }
        if (e.startLine <= prevEnd) return false;
        prevEnd = e.endLine;
        const from = doc.line(e.startLine).from;
        const to = doc.line(e.endLine).to;
        if (doc.sliceString(from, to) !== e.original) return false;
        changes.push({ from, to, insert: e.replacement });
      }
      if (current.current === id && v) {
        const first = changes.length ? Math.min(...changes.map((c) => c.from)) : 0;
        v.dispatch({ changes, selection: { anchor: first }, scrollIntoView: true });
        v.focus();
      } else {
        const next = state.update({ changes }).state;
        states.current.set(id, next);
      }
      return true;
    },
  }));

  useEffect(() => {
    const v = view.current;
    if (!v || current.current === docId) return;
    const keepState = () => {
      if (!current.current) return;
      window.clearTimeout(flashTimer.current);
      flashTimer.current = undefined;
      // Clear any transient flash highlight before caching the outgoing state.
      const cleanState = v.state.update({ effects: flashLine.of(null) }).state;
      states.current.delete(current.current); // to the end: opened last
      states.current.set(current.current, cleanState);
      for (const id of [...states.current.keys()].slice(0, -MAX_STATES)) states.current.delete(id);
    };
    if (!docId || content === null) {
      // No document (another project is loading): typing into the old one here would go nowhere.
      if (docId) return;
      keepState();
      current.current = null;
      v.setState(EditorState.create({ extensions: [theme, EditorView.editable.of(false)] }));
      return;
    }
    keepState();
    let saved = states.current.get(docId);
    if (!saved) marked.current.delete(docId);
    else {
      // The file may have changed since this state was left (another project was open meanwhile, a
      // co-author or another program wrote it): `content` is the current text, the state only adds
      // the undo history and the cursor.
      const old = saved.doc.toString();
      if (old !== content) saved = saved.update({ changes: remoteChanges(old, content), annotations: remoteTx }).state;
    }
    v.setState(
      saved ??
        EditorState.create({
          doc: content,
          extensions: [
            basicSetup,
            // Before basicSetup's keys (its Ctrl-M would take Ctrl+Shift+M)
            Prec.high(keymap.of([
              indentWithTab,
              {
                key: 'Alt-Enter',
                run: () => {
                  syncRef.current?.();
                  return true;
                },
              },
              {
                key: 'Mod-Shift-a',
                run: () => {
                  assistRef.current?.();
                  return true;
                },
              },
              {
                key: 'Mod-Shift-m',
                run: () => {
                  formulaRef.current?.();
                  return true;
                },
              },
              {
                // As in Word; also where the browser keeps Ctrl+Shift+M for itself
                key: 'Alt-=',
                run: () => {
                  formulaRef.current?.();
                  return true;
                },
              },
            ])),
            texLanguage,
            latexHighlight,
            mathPreview,
            commentsSlot.of(hideRef.current ? hiddenComments : []),
            EditorState.languageData.of(() => [{ autocomplete: completionSource }]),
            EditorView.lineWrapping,
            lintGutter(),
            flashField,
            peersField,
            notesField,
            spellSlot.of(spellRef.current ? spelling : []),
            theme,
            EditorView.domEventHandlers({
              contextmenu(e, view) {
                if (!menuRef.current) return false;
                // The browser's own menu has its spelling suggestions
                if (e.shiftKey && spellRef.current && !canChooseLanguages) return false;
                e.preventDefault();
                // Right-clicking outside the selection moves the cursor there, as in other editors.
                const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
                const sel = view.state.selection.main;
                if (pos !== null && (pos < sel.from || pos > sel.to)) view.dispatch({ selection: { anchor: pos } });
                menuRef.current(e.clientX, e.clientY);
                return true;
              },
              click(e) {
                const id = (e.target as HTMLElement).closest<HTMLElement>('[data-note]')?.dataset.note;
                if (id) noteRef.current?.(id);
                return false;
              },
              paste(e) {
                // Cells copied from a spreadsheet come as text and as a picture: the text is meant.
                const data = e.clipboardData;
                if (!imageRef.current || !data || data.types.includes('text/plain')) return false;
                const image = [...data.files].find((f) => f.type.startsWith('image/'));
                if (!image) return false;
                e.preventDefault();
                imageRef.current(image);
                return true;
              },
            }),
            EditorView.updateListener.of((u) => {
              const remote = u.transactions.every((t) => t.annotation(Transaction.remote));
              if (u.docChanged && !remote) onChangeRef.current(u.state.doc.toString());
              if (u.selectionSet || u.docChanged) {
                posRef.current?.(u.state.selection.main.head);
                const line = u.state.doc.lineAt(u.state.selection.main.head).number;
                if (line !== lastLine.current) {
                  lastLine.current = line;
                  cursorRef.current?.(line);
                }
              }
            }),
          ],
        }),
    );
    current.current = docId;
    lastLine.current = 0; // report the line in the newly opened document
    cursorRef.current?.(v.state.doc.lineAt(v.state.selection.main.head).number);
    posRef.current?.(v.state.selection.main.head);
    // Let the user type in the opened file right away; don't steal focus from a form field.
    const active = document.activeElement;
    if (!(active instanceof HTMLInputElement || active instanceof HTMLSelectElement || active instanceof HTMLTextAreaElement)) {
      v.focus();
    }
  }, [docId, content]);

  useEffect(() => {
    const v = view.current;
    if (!v || !docId || current.current !== docId) return;
    v.dispatch({ effects: commentsSlot.reconfigure(hide ? hiddenComments : []) });
  }, [hide, docId, content, commentsSlot, hiddenComments]);

  useEffect(() => {
    const v = view.current;
    if (!v || !docId || current.current !== docId) return;
    v.dispatch({ effects: spellSlot.reconfigure(spell ? spelling : []) });
  }, [spell, docId, content, spellSlot]);

  useEffect(() => {
    const v = view.current;
    if (!v || !docId || current.current !== docId) return;
    v.dispatch({ effects: setNotes.of(notes ?? []) });
  }, [notes, docId, content]);

  useEffect(() => {
    const v = view.current;
    if (!v || !docId || current.current !== docId) return;
    if (marked.current.has(docId) && marked.current.get(docId) === compile) return;
    marked.current.set(docId, compile);
    const doc = v.state.doc;
    const cm: CmDiagnostic[] = diagnostics
      .filter((d) => d.line !== null)
      .map((d) => {
        const line = doc.line(Math.min(Math.max(d.line!, 1), doc.lines));
        return { from: line.from, to: line.to, severity: d.severity, message: d.message };
      });
    v.dispatch(setDiagnostics(v.state, cm));
  }, [diagnostics, compile, docId, content]);

  useEffect(() => {
    const v = view.current;
    if (!v || !docId || current.current !== docId) return;
    v.dispatch({ effects: setPeers.of(peers ?? []) });
  }, [peers, docId, content]);

  useEffect(() => {
    const v = view.current;
    if (!v || !docId || !reveal || current.current !== docId || revealed.current === reveal.nonce) return;
    revealed.current = reveal.nonce;
    const doc = v.state.doc;
    const { from, to } = reveal;
    const exact = from !== undefined && to !== undefined && to <= doc.length ? { anchor: from, head: to } : null;
    const line = exact ? doc.lineAt(exact.anchor) : doc.line(Math.min(Math.max(reveal.line, 1), doc.lines));
    v.dispatch({
      selection: exact ?? { anchor: line.from },
      effects: [EditorView.scrollIntoView(exact?.anchor ?? line.from, { y: 'center' }), flashLine.of(line.from)],
    });
    v.focus();
    window.clearTimeout(flashTimer.current);
    const targetDoc = docId;
    flashTimer.current = window.setTimeout(() => {
      flashTimer.current = undefined;
      if (view.current === v && current.current === targetDoc) v.dispatch({ effects: flashLine.of(null) });
    }, 1500);
  }, [reveal, docId]);

  return <div className="editor" ref={host} />;
});
