import { useEffect, useRef, useState } from 'react';
import { languageName } from '../../../shared/languages.ts';
import { api, type PassageExplanation, type PassageTranslation } from '../api';
import { useTranslateTarget } from '../lib/pdfTranslate';
import { FreeLimit } from './FreeLimit';
import { Icon } from './Icon';
import { PdfAnswers, PdfAskBox, type PdfAsk, type PdfSelection } from './PdfAsk';
import { LanguageBar } from './TargetLanguage';
import { ALWAYS_AI, cached, registerFreeCache } from './WordPopup';

interface Props {
  /** The text selected in the PDF or the citations column */
  text: string;
  /** The text's language, when it could be told from the page; else the translation service detects it */
  source: string | null;
  /** Position in the scroller's content; above: the popup's bottom edge is at top */
  pos: { left: number; top: number; above: boolean; width: number };
  /** For asking about it */
  ask?: PdfAsk;
  selection?: PdfSelection;
  onClose: () => void;
}

const translations = new Map<string, Promise<PassageTranslation>>();
const explanations = new Map<string, Promise<PassageExplanation>>();
registerFreeCache(translations);

/**
 * Text dragged over in the PDF or the citations column: its translation from a free service at once, and on
 * request (or always) an AI translation with a plain-English explanation and the key terms.
 */
export function PassagePopup({ text, source, pos, ask, selection, onClose }: Props) {
  const target = useTranslateTarget();
  const [free, setFree] = useState<PassageTranslation | null>(null);
  const [freeError, setFreeError] = useState<string | null>(null);
  const [ai, setAi] = useState<PassageExplanation | null>(null);
  const [aiState, setAiState] = useState<'idle' | 'loading' | 'error'>('idle');
  const [aiError, setAiError] = useState('');
  const [alwaysAi, setAlwaysAi] = useState(() => localStorage.getItem(ALWAYS_AI) === '1');
  const [copied, setCopied] = useState(false);
  const [retryTick, setRetryTick] = useState(0);
  const copyTimer = useRef(0);
  useEffect(() => () => window.clearTimeout(copyTimer.current), []);

  /** Counts what is being looked up: an AI answer for an earlier text or language is dropped */
  const run = useRef(0);

  useEffect(() => {
    run.current++;
    let live = true;
    setFree(null);
    setFreeError(null);
    setAi(null);
    setAiState('idle');
    cached(translations, `${source}|${target}|${text}`, () => api.translate(text, source, target))
      .then((r) => live && setFree(r))
      .catch((e: Error) => live && setFreeError(e.message));
    if (localStorage.getItem(ALWAYS_AI) === '1') askAi();
    return () => {
      live = false;
    };
    // askAi reads only text and target
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, source, target, retryTick]);

  function askAi() {
    const id = run.current;
    const live = () => id === run.current;
    setAiState('loading');
    cached(explanations, `${target}|${text}`, () => api.aiPassage(text, target))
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
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const toggleAlways = (on: boolean) => {
    setAlwaysAi(on);
    localStorage.setItem(ALWAYS_AI, on ? '1' : '0');
    if (on && !ai && aiState !== 'loading') askAi();
  };

  const copy = () => {
    void navigator.clipboard.writeText(text).then(
      () => {
        setCopied(true);
        window.clearTimeout(copyTimer.current);
        copyTimer.current = window.setTimeout(() => setCopied(false), 1500);
      },
      () => {},
    );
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
        <LanguageBar source={free?.source ?? source} loading={!free && !freeError} />
        <div className="passage-source">{text}</div>

        {ai && (
          <section className="word-ai">
            <h4>
              <Icon name="ai" size={13} /> In {languageName(target)}
            </h4>
            <div className="passage-tr">{ai.translation}</div>
            <h4>In plain English</h4>
            <div className="word-def">{ai.english}</div>
            {ai.terms.length > 0 && (
              <>
                <h4>Terms</h4>
                <ul className="passage-terms">
                  {ai.terms.map((t, i) => (
                    <li key={i}>
                      {t.term} → <strong>{t.translation}</strong>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </section>
        )}
        {aiState === 'error' && <div className="word-error">AI: {aiError}</div>}

        <section>
          <h4>{languageName(target)}</h4>
          {free?.translation ? (
            <div className="passage-tr">{free.translation}</div>
          ) : (
            <div className="muted">
              {freeError ?? (free ? `The text is already in ${languageName(target)}. Choose another language above.` : 'Translating…')}
            </div>
          )}
        </section>
        <FreeLimit onUpdated={() => setRetryTick((n) => n + 1)} />
        {ask && selection && <PdfAnswers ask={ask} selection={selection} />}
      </div>

      <div className="cite-actions word-actions">
        {!ai && (
          <button className="cite-btn primary" disabled={aiState === 'loading'} onClick={() => askAi()} title="Translate with your AI settings (the Translate option's model), with a plain-English explanation and the key terms">
            <Icon name="ai" size={14} /> {aiState === 'loading' ? 'Asking…' : 'AI translation'}
          </button>
        )}
        <label className="word-always" title="Ask AI for every word and passage you look up">
          <input type="checkbox" checked={alwaysAi} onChange={(e) => toggleAlways(e.target.checked)} /> Always ask AI
        </label>
      </div>
      {ask && selection && <PdfAskBox ask={ask} selection={selection} />}
    </div>
  );
}
