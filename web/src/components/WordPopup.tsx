import { useEffect, useRef, useState } from 'react';
import { languageName, sameLanguage } from '../../../shared/languages.ts';
import { api, type WordExplanation, type WordLookup } from '../api';
import { useTranslateTarget } from '../lib/pdfTranslate';
import { FreeLimit } from './FreeLimit';
import { Icon } from './Icon';
import { PdfAnswers, PdfAskBox, type PdfAsk, type PdfSelection } from './PdfAsk';
import { LanguageBar } from './TargetLanguage';

interface Props {
  word: string;
  /** The sentence the word is in, for the AI */
  context: string;
  /** The word's language, when it could be told from its sentence or page; else the translation service detects it */
  source: string | null;
  /** Position in the scroller's content; above: the popup's bottom edge is at top */
  pos: { left: number; top: number; above: boolean; width: number };
  /** For asking about it */
  ask?: PdfAsk;
  selection?: PdfSelection;
  onClose: () => void;
}

/** Looked-up words, kept for the session so clicking a word again is instant */
const MAX_CACHE = 300;
const lookups = new Map<string, Promise<WordLookup>>();
const explanations = new Map<string, Promise<WordExplanation>>();
const freeCaches = new Set<Map<string, unknown>>([lookups]);

export function registerFreeCache(map: Map<string, unknown>) {
  freeCaches.add(map);
}

export function clearFreeCaches() {
  for (const map of freeCaches) map.clear();
}

export function cached<T>(
  map: Map<string, Promise<T>>,
  id: string,
  load: () => Promise<T>,
  shouldCache?: (value: T) => boolean,
): Promise<T> {
  let p = map.get(id);
  if (!p) {
    p = load();
    // A failure (offline, no key) or uncacheable transient error payload is tried again next time
    p.then(
      (v) => {
        if (shouldCache && !shouldCache(v) && map.get(id) === p) map.delete(id);
      },
      () => {
        if (map.get(id) === p) map.delete(id);
      },
    );
    if (map.size >= MAX_CACHE) {
      const oldest = map.keys().next().value;
      if (oldest !== undefined) map.delete(oldest);
    }
    map.set(id, p);
  }
  return p;
}

export const ALWAYS_AI = 'syntex.wordPopup.alwaysAi';

/**
 * A word looked up in the PDF or the citations column: its translations and (for an English word) definitions from
 * free dictionaries at once, and on request (or always, if ticked) an AI reading of the word in
 * its sentence.
 */
export function WordPopup({ word, context, source, pos, ask, selection, onClose }: Props) {
  const target = useTranslateTarget();
  const [lookup, setLookup] = useState<WordLookup | null>(null);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [ai, setAi] = useState<WordExplanation | null>(null);
  const [aiState, setAiState] = useState<'idle' | 'loading' | 'error'>('idle');
  const [aiError, setAiError] = useState('');
  const [alwaysAi, setAlwaysAi] = useState(() => localStorage.getItem(ALWAYS_AI) === '1');
  const [retryTick, setRetryTick] = useState(0);

  /** Counts what is being looked up: an AI answer for an earlier text or language is dropped */
  const run = useRef(0);

  useEffect(() => {
    run.current++;
    let live = true;
    setLookup(null);
    setLookupError(null);
    setAi(null);
    setAiState('idle');
    cached(
      lookups,
      `${source}|${target}|${word.toLowerCase()}`,
      () => api.dictionary(word, source, target),
      (r) => !r.errors.translation && !r.errors.english,
    )
      .then((r) => live && setLookup(r))
      .catch((e: Error) => live && setLookupError(e.message));
    if (localStorage.getItem(ALWAYS_AI) === '1') askAi();
    return () => {
      live = false;
    };
    // askAi reads only word, context and target
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [word, context, source, target, retryTick]);

  function askAi() {
    const id = run.current;
    const live = () => id === run.current;
    setAiState('loading');
    cached(explanations, `${target}|${word.toLowerCase()}\n${context}`, () => api.aiWord(word, context, target))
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

  const loading = !lookup && !lookupError;
  const lemma = lookup?.lemma;
  const from = lookup?.source ?? source;
  const already = !!from && sameLanguage(from, target);
  const isEnglish = !from || sameLanguage(from, 'en');
  const tureng = (isEnglish && target === 'tr') || (from === 'tr' && target === 'en');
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
        <LanguageBar source={from} loading={loading} />
        {ai && (
          <section className="word-ai">
            <h4>
              <Icon name="ai" size={13} /> In this sentence <span className="muted">· {ai.pos}</span>
            </h4>
            <div className="word-tr">{ai.translations.join(', ')}</div>
            {ai.note && <div className="word-note">{ai.note}</div>}
            <div className="word-def">{ai.english}</div>
            {ai.synonyms.length > 0 && <div className="word-syn">≈ {ai.synonyms.join(', ')}</div>}
          </section>
        )}
        {aiState === 'error' && <div className="word-error">AI: {aiError}</div>}

        <section>
          <h4>{languageName(target)}</h4>
          {loading ? (
            <div className="muted">Looking up…</div>
          ) : lookup?.translations.length ? (
            <div className="word-tr">{lookup.translations.join(', ')}</div>
          ) : (
            <div className="muted">
              {lookup?.errors.translation ??
                lookupError ??
                (already ? `The word is already in ${languageName(target)}. Choose another language above.` : 'No translation found.')}
            </div>
          )}
        </section>

        {(isEnglish || !!lookup?.english.length) && (
          <section>
            <h4>{target === 'en' ? 'Definition' : 'English'}</h4>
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
        )}

        {(tureng || isEnglish) && (
          <div className="cite-links">
            {tureng && (
              <a href={`https://tureng.com/en/turkish-english/${query}`} target="_blank" rel="noreferrer">
                Tureng
              </a>
            )}
            {isEnglish && (
              <a href={`https://dictionary.cambridge.org/dictionary/english/${query}`} target="_blank" rel="noreferrer">
                Cambridge
              </a>
            )}
          </div>
        )}
        <FreeLimit onUpdated={() => setRetryTick((n) => n + 1)} />
        {ask && selection && <PdfAnswers ask={ask} selection={selection} />}
      </div>

      <div className="cite-actions word-actions">
        {!ai && (
          <button className="cite-btn primary" disabled={aiState === 'loading'} onClick={() => askAi()} title="Translate and explain the word in its sentence with your AI settings (the Translate option's model)">
            <Icon name="ai" size={14} /> {aiState === 'loading' ? 'Asking…' : 'AI translation (in context)'}
          </button>
        )}
        <label className="word-always" title="Ask AI for every word you look up">
          <input type="checkbox" checked={alwaysAi} onChange={(e) => toggleAlways(e.target.checked)} /> Always ask AI
        </label>
      </div>
      {ask && selection && <PdfAskBox ask={ask} selection={selection} />}
    </div>
  );
}
