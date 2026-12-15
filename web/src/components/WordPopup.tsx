import { useEffect, useState } from 'react';
import { api, type WordExplanation, type WordLookup } from '../api';
import { FreeLimit } from './FreeLimit';
import { Icon } from './Icon';

interface Props {
  word: string;
  /** The sentence the word is in, for the AI */
  context: string;
  /** Position in the scroller's content; above: the popup's bottom edge is at top */
  pos: { left: number; top: number; above: boolean; width: number };
  onClose: () => void;
}

/** Looked-up words, kept for the session so clicking a word again is instant */
const lookups = new Map<string, Promise<WordLookup>>();
const explanations = new Map<string, Promise<WordExplanation>>();

export function cached<T>(map: Map<string, Promise<T>>, id: string, load: () => Promise<T>): Promise<T> {
  let p = map.get(id);
  if (!p) {
    p = load();
    // A failure (offline, no key) is tried again the next time
    p.catch(() => map.delete(id));
    map.set(id, p);
  }
  return p;
}

export const ALWAYS_AI = 'syntex.wordPopup.alwaysAi';

/**
 * Alt+double-click on a word in the PDF: its Turkish translations and English definitions from
 * free dictionaries at once, and on request (or always, if ticked) an AI reading of the word in
 * its sentence.
 */
export function WordPopup({ word, context, pos, onClose }: Props) {
  const [lookup, setLookup] = useState<WordLookup | null>(null);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [ai, setAi] = useState<WordExplanation | null>(null);
  const [aiState, setAiState] = useState<'idle' | 'loading' | 'error'>('idle');
  const [aiError, setAiError] = useState('');
  const [alwaysAi, setAlwaysAi] = useState(() => localStorage.getItem(ALWAYS_AI) === '1');

  useEffect(() => {
    let live = true;
    setLookup(null);
    setLookupError(null);
    setAi(null);
    setAiState('idle');
    cached(lookups, word.toLowerCase(), () => api.dictionary(word))
      .then((r) => live && setLookup(r))
      .catch((e: Error) => live && setLookupError(e.message));
    if (localStorage.getItem(ALWAYS_AI) === '1') askAi(() => live);
    return () => {
      live = false;
    };
    // askAi reads only word and context
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [word, context]);

  function askAi(live = () => true) {
    setAiState('loading');
    cached(explanations, `${word.toLowerCase()}\n${context}`, () => api.aiWord(word, context))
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

  const loading = !lookup && !lookupError;
  const lemma = lookup?.lemma;
  const query = encodeURIComponent((lemma ?? word).toLowerCase());

  return (
    <div
      className={`cite-popup word-popup${pos.above ? ' above' : ''}`}
      style={{ left: pos.left, top: pos.top, width: pos.width }}
      onDoubleClick={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="cite-head">
        <span className="word-title">
          <strong>{word}</strong>
          {lookup?.phonetic && <span className="muted"> {lookup.phonetic}</span>}
          {lemma && <span className="muted"> · {lemma}</span>}
        </span>
        <span className="spacer" />
        <button className="cite-icon" onClick={onClose} title="Close (Esc)">
          <Icon name="plus" size={15} className="rotate45" />
        </button>
      </div>

      <div className="cite-body word-body">
        {ai && (
          <section className="word-ai">
            <h4>
              <Icon name="sparkles" size={12} /> In this sentence <span className="muted">· {ai.pos}</span>
            </h4>
            <div className="word-tr">{ai.turkish.join(', ')}</div>
            {ai.turkish_note && <div className="word-note">{ai.turkish_note}</div>}
            <div className="word-def">{ai.english}</div>
            {ai.synonyms.length > 0 && <div className="word-syn">≈ {ai.synonyms.join(', ')}</div>}
          </section>
        )}
        {aiState === 'error' && <div className="word-error">AI: {aiError}</div>}

        <section>
          <h4>Turkish</h4>
          {loading ? (
            <div className="muted">Looking up…</div>
          ) : lookup?.turkish.length ? (
            <div className="word-tr">{lookup.turkish.join(', ')}</div>
          ) : (
            <div className="muted">{lookup?.errors.turkish ?? lookupError ?? 'No translation found.'}</div>
          )}
        </section>

        <section>
          <h4>English</h4>
          {loading ? (
            <div className="muted">Looking up…</div>
          ) : lookup?.english.length ? (
            lookup.english.map((s) => (
              <div key={s.pos} className="word-sense">
                <span className="word-pos">{s.pos}</span>
                <ol>
                  {s.definitions.map((d, i) => (
                    <li key={i}>
                      {d.text}
                      {d.example && <span className="word-example"> “{d.example}”</span>}
                    </li>
                  ))}
                </ol>
                {s.synonyms.length > 0 && <div className="word-syn">≈ {s.synonyms.join(', ')}</div>}
              </div>
            ))
          ) : (
            <div className="muted">{lookup?.errors.english ?? lookupError ?? 'Not in the dictionary.'}</div>
          )}
        </section>

        <div className="cite-links">
          <a href={`https://tureng.com/en/turkish-english/${query}`} target="_blank" rel="noreferrer">
            Tureng
          </a>
          <a href={`https://dictionary.cambridge.org/dictionary/english/${query}`} target="_blank" rel="noreferrer">
            Cambridge
          </a>
        </div>
        <FreeLimit />
      </div>

      <div className="cite-actions word-actions">
        {!ai && (
          <button className="cite-btn primary" disabled={aiState === 'loading'} onClick={() => askAi()} title="Translate and explain the word in its sentence with your AI settings (the Translate option's model)">
            <Icon name="sparkles" size={13} /> {aiState === 'loading' ? 'Asking AI…' : 'Ask AI (in context)'}
          </button>
        )}
        <label className="word-always" title="Ask AI for every word you look up">
          <input type="checkbox" checked={alwaysAi} onChange={(e) => toggleAlways(e.target.checked)} /> Always ask AI
        </label>
      </div>
    </div>
  );
}
