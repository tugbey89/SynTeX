import { useEffect, useRef, useState } from 'react';
import type { DocumentWords } from '../../../shared/wordCount.ts';

/** The paper's length in the log bar; a click shows it by section. */
export function WordCount({ words }: { words: DocumentWords }) {
  /** Where the list opens: above the bar, which would cut it off */
  const [open, setOpen] = useState<{ right: number; bottom: number } | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(null);
    };
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(null);
    window.addEventListener('mousedown', down, true);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('mousedown', down, true);
      window.removeEventListener('keydown', key);
    };
  }, [open]);

  const n = (x: number) => x.toLocaleString();
  return (
    <div className="word-count" ref={ref}>
      <button className="link" aria-expanded={!!open}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setOpen((o) => (o ? null : { right: window.innerWidth - r.right, bottom: window.innerHeight - r.top + 6 }));
        }}
        title="Words in the text, without the abstract, captions and references">
        {n(words.text)} words
      </button>
      {open && (
        <div className="word-count-pop" role="dialog" aria-label="Word count" style={open}>
          <table>
            <tbody>
              <tr className="sum">
                <td>Text</td>
                <td>{n(words.text)}</td>
              </tr>
              <tr>
                <td>Abstract</td>
                <td>{n(words.abstract)}</td>
              </tr>
              <tr>
                <td>Figure and table captions</td>
                <td>{n(words.captions)}</td>
              </tr>
            </tbody>
          </table>
          {words.sections.length > 0 && (
            <table>
              <tbody>
                {words.sections.map((s, i) => (
                  <tr key={i} className={`level-${s.level}`}>
                    <td>{s.title || 'Untitled'}</td>
                    <td>{n(s.words)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="hint">Counted as you type, in all files of the document. A formula in the text counts as one word; journals may count differently.</p>
        </div>
      )}
    </div>
  );
}
