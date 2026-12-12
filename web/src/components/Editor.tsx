import { useEffect, useImperativeHandle, useRef, type Ref } from 'react';
import { basicSetup } from 'codemirror';
import { EditorState } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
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
}

const texLanguage = StreamLanguage.define(stex);

const theme = EditorView.theme({
  '&': { height: '100%', fontSize: '14px' },
  '.cm-scroller': { fontFamily: "'JetBrains Mono', 'Fira Code', ui-monospace, monospace", lineHeight: '1.6' },
  '.cm-content': { padding: '12px 0' },
  '.cm-tooltip-autocomplete ul li[aria-selected]': { background: '#2f5fd0' },
});

export function Editor({ ref, docId, content, diagnostics, reveal, onChange, getCompletionData }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  // Her belgenin kendi durumu (geri alma geçmişi, imleç) dosyalar arasında geçişte korunur.
  const states = useRef(new Map<string, EditorState>());
  const current = useRef<string | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const dataRef = useRef(getCompletionData);
  dataRef.current = getCompletionData;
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
            keymap.of([indentWithTab]),
            texLanguage,
            EditorState.languageData.of(() => [{ autocomplete: completionSource }]),
            EditorView.lineWrapping,
            lintGutter(),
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
    v.dispatch({ selection: { anchor: line.from }, effects: EditorView.scrollIntoView(line.from, { y: 'center' }) });
    v.focus();
  }, [reveal, docId]);

  return <div className="editor" ref={host} />;
}
