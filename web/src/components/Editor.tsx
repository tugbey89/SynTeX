import { useEffect, useImperativeHandle, useRef, type Ref } from 'react';
import { basicSetup } from 'codemirror';
import { EditorState, StateEffect, StateField } from '@codemirror/state';
import { Decoration, EditorView, keymap, type DecorationSet } from '@codemirror/view';
import { indentWithTab } from '@codemirror/commands';
import { StreamLanguage } from '@codemirror/language';
import { stex } from '@codemirror/legacy-modes/mode/stex';
import { lintGutter, setDiagnostics, type Diagnostic as CmDiagnostic } from '@codemirror/lint';
import type { Diagnostic } from '../api';
import { latexCompletionSource, type CompletionData } from '../lib/completions';

export interface EditorHandle {
  /** Bir belgenin metnini dışarıdan değiştirir (geri alma geçmişi korunur). */
  setText(docId: string, text: string): void;
  /** Açık belgede imlecin bulunduğu yere metin ekler. */
  insert(text: string): void;
  /** Belgenin saklanan durumunu unutur (silinen/yeniden adlandırılan dosyalar için). */
  forget(docId: string): void;
  /** Açık belgedeki seçim; seçim boşsa imlecin bulunduğu paragraf. */
  getSelection(): TextSelection | null;
  /** Bir aralığı değiştirir; aralıktaki metin beklenenden farklıysa metni arar. Başarıyı döndürür. */
  replaceRange(docId: string, from: number, to: number, expected: string, text: string): boolean;
  /**
   * Satır düzenlemelerini tek işlemde uygular (tek adımda geri alınır).
   * Belge editörde hiç açılmamışsa false döner.
   */
  applyLineEdits(docId: string, edits: LineEdit[]): boolean;
  /** Açık belgede imlecin bulunduğu satır (1 tabanlı). */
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

/** Satır düzenlemelerini bir metne uygular; asıl satırlar eşleşmezse null döner. */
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
  /** Belgeyi benzersiz tanımlayan anahtar (proje + yol). Değişince editör o belgeye geçer. */
  docId: string | null;
  /** docId için yüklenmiş içerik; editör o belgeyi ilk kez açarken kullanır. */
  content: string | null;
  diagnostics: Diagnostic[];
  reveal: { line: number; nonce: number } | null;
  onChange: (text: string) => void;
  getCompletionData: () => CompletionData;
  /** Ctrl+Shift+A: yazım asistanı */
  onAssist?: () => void;
  /** Alt+Enter: imlecin bulunduğu yeri PDF'te göster */
  onSyncToPdf?: () => void;
}

const texLanguage = StreamLanguage.define(stex);

/** Gidilen satırı kısa süre vurgular (hata satırı, PDF'ten gelinen satır). */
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
  '.cm-scroller': { fontFamily: "'JetBrains Mono', 'Fira Code', ui-monospace, monospace", lineHeight: '1.6' },
  '.cm-content': { padding: '12px 0' },
  '.cm-tooltip-autocomplete ul li[aria-selected]': { background: '#2f5fd0' },
});

export function Editor({ ref, docId, content, diagnostics, reveal, onChange, getCompletionData, onAssist, onSyncToPdf }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  // Her belgenin kendi durumu (geri alma geçmişi, imleç) dosyalar arasında geçişte korunur.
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
  // Kaynak fonksiyonu bir kez oluşturulmalı: CodeMirror sonuçları kaynağın kimliğiyle eşleştirir,
  // her sorguda yeni fonksiyon verilirse sonuçlar "eski" sayılıp atılır.
  const completionSource = useRef(latexCompletionSource(() => dataRef.current())).current;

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
    insert(text) {
      const v = view.current;
      if (!v || !current.current) return;
      let { from, to } = v.state.selection.main;
      // İmleç önsözdeyse (\begin{document} öncesi) metni belge gövdesinin sonuna, kaynakçadan önceye koy.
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
        // İmleci eklenen bloğun sonunda bırak (sondaki boş satırların önünde)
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
        // Boş satırlarla sınırlı paragrafı seç
        let first = doc.lineAt(from).number;
        let last = first;
        // Boş satırlar ve yapı satırları (\begin, \end, \section, \label, yorum) paragraf sınırıdır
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
            EditorState.languageData.of(() => [{ autocomplete: completionSource }]),
            EditorView.lineWrapping,
            lintGutter(),
            flashField,
            theme,
            EditorView.updateListener.of((u) => {
              if (u.docChanged) onChangeRef.current(u.state.doc.toString());
            }),
          ],
        }),
    );
    current.current = docId;
    // Açılan dosyada hemen yazılabilsin; bir form alanı odaktaysa onu bölme.
    const active = document.activeElement;
    if (!(active instanceof HTMLInputElement || active instanceof HTMLSelectElement || active instanceof HTMLTextAreaElement)) {
      v.focus();
    }
  }, [docId, content]);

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
