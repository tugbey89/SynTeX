import { useEffect, useImperativeHandle, useRef, type Ref } from 'react';
import { basicSetup } from 'codemirror';
import { Compartment, EditorState, StateEffect, StateField, Transaction, type ChangeSpec } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, keymap, type DecorationSet } from '@codemirror/view';
import { textEdits } from '../../../shared/merge.ts';
import { indentWithTab } from '@codemirror/commands';
import { StreamLanguage } from '@codemirror/language';
import { stex } from '@codemirror/legacy-modes/mode/stex';
import { lintGutter, setDiagnostics, type Diagnostic as CmDiagnostic } from '@codemirror/lint';
import type { Diagnostic } from '../api';
import { latexHighlight, hideComments } from '../lib/comments';
import { latexCompletionSource, type CompletionData } from '../lib/completions';
import { mathPreview } from '../lib/mathPreview';

export interface EditorHandle {
  /** Replaces a document's text from outside (undo history is kept). */
  setText(docId: string, text: string): void;
  /**
   * Applies text that changed elsewhere (Google Drive, another program) as small changes, so the
   * cursor stays where it is. It isn't added to undo (Ctrl+Z undoes only your own typing) and
   * doesn't call onChange.
   */
  applyRemote(docId: string, text: string): void;
  /** Inserts text at the cursor in the open document. */
  insert(text: string): void;
  /** Forgets a document's stored state (for deleted/renamed files). */
  forget(docId: string): void;
  /** The selection in the open document; if empty, the paragraph at the cursor. */
  getSelection(): TextSelection | null;
  /** Replaces a range; if the text there isn't what's expected, searches for it. Returns whether it succeeded. */
  replaceRange(docId: string, from: number, to: number, expected: string, text: string): boolean;
  /**
   * Applies line edits in one transaction (undone in one step).
   * Returns false if the document was never opened in the editor.
   */
  applyLineEdits(docId: string, edits: LineEdit[]): boolean;
  /** The cursor's line in the open document (1-based). */
  getCursorLine(): { docId: string; line: number } | null;
}

export interface TextSelection {
  docId: string;
  from: number;
  to: number;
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

/** Applies line edits to a text; returns null if the original lines don't match. */
export function applyLineEditsToText(text: string, edits: LineEdit[]): string | null {
  const lines = text.split('\n');
  for (const e of [...edits].sort((a, b) => b.startLine - a.startLine)) {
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
  reveal: { line: number; nonce: number } | null;
  onChange: (text: string) => void;
  getCompletionData: () => CompletionData;
  /** Ctrl+Shift+A: writing assistant */
  onAssist?: () => void;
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

/** CodeMirror changes for the edits that turn `from` into `to`. */
function remoteChanges(from: string, to: string): ChangeSpec[] {
  return textEdits(from, to).map((e) => ({ from: e.from, to: e.to, insert: e.insert }));
}
const remoteTx = [Transaction.addToHistory.of(false), Transaction.remote.of(true)];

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
  '&': { height: '100%', fontSize: '14px' },
  '.cm-scroller': { fontFamily: "'JetBrains Mono', 'Fira Code', ui-monospace, 'Cascadia Mono', Consolas, monospace", lineHeight: '1.6' },
  '.cm-content': { padding: '12px 0' },
  '.cm-tooltip-autocomplete ul li[aria-selected]': { background: '#2f5fd0' },
});

export function Editor({ ref, docId, content, diagnostics, reveal, onChange, getCompletionData, onAssist, onSyncToPdf, hideComments: hide = false, onShowComments, peers, onCursorLine }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  // Each document's own state (undo history, cursor) is kept when switching files.
  const states = useRef(new Map<string, EditorState>());
  const current = useRef<string | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const dataRef = useRef(getCompletionData);
  dataRef.current = getCompletionData;
  const assistRef = useRef(onAssist);
  assistRef.current = onAssist;
  const syncRef = useRef(onSyncToPdf);
  syncRef.current = onSyncToPdf;
  // The source function must be created once: CodeMirror matches results by the source's identity,
  // and a new function on every query makes results count as stale and get dropped.
  const completionSource = useRef(latexCompletionSource(() => dataRef.current())).current;
  const showRef = useRef(onShowComments);
  showRef.current = onShowComments;
  const cursorRef = useRef(onCursorLine);
  cursorRef.current = onCursorLine;
  const lastLine = useRef(0);
  // One compartment and extension for all documents; switching files re-applies the current setting.
  const commentsSlot = useRef(new Compartment()).current;
  const hiddenComments = useRef(hideComments(() => showRef.current?.())).current;
  const hideRef = useRef(hide);
  hideRef.current = hide;

  useEffect(() => {
    const v = new EditorView({ parent: host.current! });
    view.current = v;
    return () => v.destroy();
  }, []);

  useImperativeHandle(ref, () => ({
    setText(id, text) {
      const v = view.current;
      if (v && current.current === id) {
        v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: text } });
        return;
      }
      const saved = states.current.get(id);
      if (saved) states.current.set(id, saved.update({ changes: { from: 0, to: saved.doc.length, insert: text } }).state);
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
    insert(text) {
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
      }
      v.dispatch({
        changes: { from, to, insert: text },
        // Leave the cursor at the end of the inserted block (before trailing blank lines)
        selection: { anchor: from + text.trimEnd().length },
        scrollIntoView: true,
      });
      v.focus();
    },
    forget(id) {
      states.current.delete(id);
      if (current.current === id) current.current = null;
    },
    getSelection() {
      const v = view.current;
      if (!v || !current.current) return null;
      const doc = v.state.doc;
      let { from, to } = v.state.selection.main;
      if (from === to) {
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
        text: doc.sliceString(from, to),
        before: doc.sliceString(Math.max(0, from - 3000), from),
        after: doc.sliceString(to, Math.min(doc.length, to + 3000)),
      };
    },
    replaceRange(id, from, to, expected, text) {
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
      v.dispatch({
        changes: { from, to, insert: text },
        selection: { anchor: from, head: from + text.length },
        scrollIntoView: true,
      });
      v.focus();
      return true;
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
      const changes = [];
      for (const e of edits) {
        if (e.endLine > doc.lines) return false;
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
    if (!v || !docId || content === null || current.current === docId) return;
    if (current.current) states.current.set(current.current, v.state);
    const saved = states.current.get(docId);
    v.setState(
      saved ??
        EditorState.create({
          doc: content,
          extensions: [
            basicSetup,
            keymap.of([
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
            ]),
            texLanguage,
            latexHighlight,
            mathPreview,
            commentsSlot.of(hideRef.current ? hiddenComments : []),
            EditorState.languageData.of(() => [{ autocomplete: completionSource }]),
            EditorView.lineWrapping,
            lintGutter(),
            flashField,
            peersField,
            theme,
            EditorView.updateListener.of((u) => {
              const remote = u.transactions.every((t) => t.annotation(Transaction.remote));
              if (u.docChanged && !remote) onChangeRef.current(u.state.doc.toString());
              if (u.selectionSet || u.docChanged) {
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
    // Let the user type in the opened file right away; don't steal focus from a form field.
    const active = document.activeElement;
    if (!(active instanceof HTMLInputElement || active instanceof HTMLSelectElement || active instanceof HTMLTextAreaElement)) {
      v.focus();
    }
  }, [docId, content]);

  useEffect(() => {
    const v = view.current;
    if (!v || current.current !== docId) return;
    v.dispatch({ effects: commentsSlot.reconfigure(hide ? hiddenComments : []) });
  }, [hide, docId, content, commentsSlot, hiddenComments]);

  useEffect(() => {
    const v = view.current;
    if (!v || current.current !== docId) return;
    const doc = v.state.doc;
    const cm: CmDiagnostic[] = diagnostics
      .filter((d) => d.line !== null)
      .map((d) => {
        const line = doc.line(Math.min(Math.max(d.line!, 1), doc.lines));
        return { from: line.from, to: line.to, severity: d.severity, message: d.message };
      });
    v.dispatch(setDiagnostics(v.state, cm));
  }, [diagnostics, docId, content]);

  useEffect(() => {
    const v = view.current;
    if (!v || current.current !== docId) return;
    v.dispatch({ effects: setPeers.of(peers ?? []) });
    lastLine.current = 0; // report the line in the newly opened document
    cursorRef.current?.(v.state.doc.lineAt(v.state.selection.main.head).number);
  }, [peers, docId, content]);

  useEffect(() => {
    const v = view.current;
    if (!v || !reveal || current.current !== docId) return;
    const doc = v.state.doc;
    const line = doc.line(Math.min(Math.max(reveal.line, 1), doc.lines));
    v.dispatch({
      selection: { anchor: line.from },
      effects: [EditorView.scrollIntoView(line.from, { y: 'center' }), flashLine.of(line.from)],
    });
    v.focus();
    window.setTimeout(() => v.dispatch({ effects: flashLine.of(null) }), 1500);
  }, [reveal, docId]);

  return <div className="editor" ref={host} />;
}
