import { useEffect, useRef } from 'react';
import { basicSetup } from 'codemirror';
import { EditorState } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { indentWithTab } from '@codemirror/commands';
import { StreamLanguage } from '@codemirror/language';
import { stex } from '@codemirror/legacy-modes/mode/stex';
import { lintGutter, setDiagnostics, type Diagnostic as CmDiagnostic } from '@codemirror/lint';
import type { Diagnostic } from '../api';

interface Props {
  /** Belgeyi benzersiz tanımlayan anahtar (proje + yol). Değişince editör o belgeye geçer. */
  docId: string | null;
  /** docId için yüklenmiş içerik; editör o belgeyi ilk kez açarken kullanır. */
  content: string | null;
  diagnostics: Diagnostic[];
  reveal: { line: number; nonce: number } | null;
  onChange: (text: string) => void;
}

const texLanguage = StreamLanguage.define(stex);

const theme = EditorView.theme({
  '&': { height: '100%', fontSize: '14px' },
  '.cm-scroller': { fontFamily: "'JetBrains Mono', 'Fira Code', ui-monospace, monospace", lineHeight: '1.6' },
  '.cm-content': { padding: '12px 0' },
});

export function Editor({ docId, content, diagnostics, reveal, onChange }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  // Her belgenin kendi durumu (geri alma geçmişi, imleç) dosyalar arasında geçişte korunur.
  const states = useRef(new Map<string, EditorState>());
  const current = useRef<string | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    const v = new EditorView({ parent: host.current! });
    view.current = v;
    return () => v.destroy();
  }, []);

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
