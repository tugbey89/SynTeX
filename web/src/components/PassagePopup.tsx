import { useEffect, useState } from 'react';
import { api, type PassageExplanation } from '../api';
import { FreeLimit } from './FreeLimit';
import { Icon } from './Icon';
import { ALWAYS_AI, cached } from './WordPopup';

interface Props {
  /** The text selected in the PDF */
  text: string;
  /** Position in the scroller's content; above: the popup's bottom edge is at top */
  pos: { left: number; top: number; above: boolean; width: number };
  onClose: () => void;
}

const translations = new Map<string, Promise<{ turkish: string }>>();
const explanations = new Map<string, Promise<PassageExplanation>>();

/**
 * Text dragged over in the PDF: its Turkish translation from a free service at once, and on
 * request (or always) an AI translation with a plain-English explanation and the key terms.
 */
export function PassagePopup({ text, pos, onClose }: Props) {
  const [free, setFree] = useState<string | null>(null);
  const [freeError, setFreeError] = useState<string | null>(null);
  const [ai, setAi] = useState<PassageExplanation | null>(null);
  const [aiState, setAiState] = useState<'idle' | 'loading' | 'error'>('idle');
  const [aiError, setAiError] = useState('');
  const [alwaysAi, setAlwaysAi] = useState(() => localStorage.getItem(ALWAYS_AI) === '1');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let live = true;
    setFree(null);
    setFreeError(null);
    setAi(null);
    setAiState('idle');
    cached(translations, text, () => api.translate(text))
      .then((r) => live && setFree(r.turkish))
      .catch((e: Error) => live && setFreeError(e.message));
    if (localStorage.getItem(ALWAYS_AI) === '1') askAi(() => live);
    return () => {
      live = false;
    };
    // askAi reads only text
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text]);

  function askAi(live = () => true) {
    setAiState('loading');
    cached(explanations, text, () => api.aiPassage(text))
      .then((r) => {
        if (!live()) return;
        setAi(r);
        setAiState('idle');
      })
      .catch((e: Error) => {
        if (!live()) return;
        setAiError(e.message);
        setAiState('error');
      });
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const toggleAlways = (on: boolean) => {
    setAlwaysAi(on);
    localStorage.setItem(ALWAYS_AI, on ? '1' : '0');
    if (on && !ai && aiState !== 'loading') askAi();
  };

  const copy = () => {
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <div
      className={`cite-popup word-popup${pos.above ? ' above' : ''}`}
      style={{ left: pos.left, top: pos.top, width: pos.width }}
      onDoubleClick={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div className="cite-head">
        <span className="word-title">
          <strong>Translation</strong>
        </span>
        <span className="spacer" />
        <button className="cite-icon" onClick={copy} title="Copy the selected text">
          <Icon name={copied ? 'check' : 'filetext'} size={14} />
        </button>
        <button className="cite-icon" onClick={onClose} title="Close (Esc)">
          <Icon name="plus" size={15} className="rotate45" />
        </button>
      </div>

      <div className="cite-body word-body">
        <div className="passage-source">{text}</div>

        {ai && (
          <section className="word-ai">
            <h4>
              <Icon name="sparkles" size={12} /> AI
            </h4>
            <div className="passage-tr">{ai.turkish}</div>
            <h4>In plain English</h4>
            <div className="word-def">{ai.english}</div>
            {ai.terms.length > 0 && (
              <>
                <h4>Terms</h4>
                <ul className="passage-terms">
                  {ai.terms.map((t, i) => (
                    <li key={i}>
                      {t.en} → <strong>{t.tr}</strong>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </section>
        )}
        {aiState === 'error' && <div className="word-error">AI: {aiError}</div>}

        <section>
          <h4>Turkish</h4>
          {free ? (
            <div className="passage-tr">{free}</div>
          ) : (
            <div className="muted">{freeError ?? 'Translating…'}</div>
          )}
        </section>
        <FreeLimit />
      </div>

      <div className="cite-actions word-actions">
        {!ai && (
          <button className="cite-btn primary" disabled={aiState === 'loading'} onClick={() => askAi()} title="Translate with your AI settings (the Translate option's model), with a plain-English explanation and the key terms">
            <Icon name="sparkles" size={13} /> {aiState === 'loading' ? 'Asking AI…' : 'Ask AI'}
          </button>
        )}
        <label className="word-always" title="Ask AI for every word and passage you look up">
          <input type="checkbox" checked={alwaysAi} onChange={(e) => toggleAlways(e.target.checked)} /> Always ask AI
        </label>
      </div>
    </div>
  );
}
