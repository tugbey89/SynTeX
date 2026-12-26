import { useState } from 'react';
import type { ReadCandidate, SourceSearch as Search } from '../lib/sourceFinder';

interface Props {
  search: Search;
  /** null: the sentence cites nothing yet, so a source is added */
  replaces: string | null;
  onUse: (c: ReadCandidate, beside: boolean) => Promise<void>;
  onStop: () => void;
  onClose: () => void;
}

/** Papers found for a sentence, with what each says about it; using one changes the .tex and .bib files. */
export function SourceSearch({ search, replaces, onUse, onStop, onClose }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const use = async (c: ReadCandidate, beside: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await onUse(c, beside);
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  };
  const good = search.read.filter((c) => c.result?.verdict === 'supports' || c.result?.verdict === 'partly');
  const maybe = search.read.filter((c) => c.result?.verdict === 'not-found' && c.result.basis === 'abstract');
  const rest = search.read.length - good.length - maybe.length;

  const card = (c: ReadCandidate) => (
    <li key={c.doi ?? c.title} className={`v-${c.result!.verdict}`}>
      <div className="check-head">
        <b>{c.title}</b>
        <span className="check-verdict">{{ supports: '✓ Says it', partly: '◐ Partly', 'not-found': 'Not in its abstract', contradicts: '' }[c.result!.verdict]}</span>
      </div>
      <div className="check-title">
        {[c.authors, c.venue, c.year].filter(Boolean).join(' · ')} · {c.result!.basis === 'pdf' ? 'PDF read' : 'only its abstract read'}
        {c.key && ` · in your .bib as ${c.key}`}
      </div>
      <div className="check-reason">{c.result!.reason}</div>
      {c.result!.quote && (
        <blockquote>
          {c.result!.quote}
          <span className="check-page">{c.result!.page ? `p. ${c.result!.page}` : 'abstract'}</span>
        </blockquote>
      )}
      <div className="check-actions">
        {replaces === null ? (
          <button className="link" disabled={busy} onClick={() => void use(c, false)}>
            Cite it here
          </button>
        ) : (
          <>
            <button className="link" disabled={busy} onClick={() => void use(c, false)} title={`Cite it here in place of ${replaces}`}>
              Use instead
            </button>
            <button className="link" disabled={busy} onClick={() => void use(c, true)} title={`Cite it here together with ${replaces}`}>
              Add beside it
            </button>
          </>
        )}
        {c.doi && (
          <a href={`https://doi.org/${encodeURI(c.doi)}`} target="_blank" rel="noreferrer">
            Publisher ↗
          </a>
        )}
      </div>
    </li>
  );

  return (
    <div className="source-search" onClick={(e) => e.stopPropagation()}>
      <div className="source-search-head">
        {search.busy ? (
          <>
            <span className="spinner" /> {search.busy === 'searching' ? 'Looking for papers…' : `Reading ${search.total} papers… ${search.read.length}/${search.total}`}
            <button className="link" onClick={onStop}>
              Stop
            </button>
          </>
        ) : (
          <>
            <span>{good.length ? `${good.length} ${good.length === 1 ? 'paper says' : 'papers say'} it` : search.error ? 'The search didn’t finish' : 'No paper that says it was found'}</span>
            <button className="link" onClick={onClose}>
              Close
            </button>
          </>
        )}
      </div>
      {search.needs && <div className="muted">Needed: {search.needs}</div>}
      {(error ?? search.error) && <div className="check-old">{error ?? search.error}</div>}
      <ul>{good.map(card)}</ul>
      {maybe.length > 0 && (
        <details open={!good.length && !search.busy}>
          <summary>{maybe.length} more may fit, but only the abstract could be read</summary>
          <ul>{maybe.map(card)}</ul>
        </details>
      )}
      {!search.busy && rest > 0 && <div className="muted">{rest} {rest === 1 ? 'other was' : 'others were'} read and left out.</div>}
    </div>
  );
}
