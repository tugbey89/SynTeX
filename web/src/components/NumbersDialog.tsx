import { useEffect, useRef, useState } from 'react';
import { readable } from '../../../shared/citeCheck.ts';
import { api, type NumberIssue } from '../api';
import { Dialog } from './Dialog';

/** The last answer of each project, so that going to a place and coming back doesn't cost a new check */
const last = new Map<string, { documents: string[]; issues: NumberIssue[] }>();

interface Props {
  project: string;
  /** .tex files that are documents of their own; the main file first */
  documents: string[];
  beforeStart: () => Promise<void>;
  onGoTo: (place: NumberIssue['places'][number]) => void;
  onClose: () => void;
}

/** Quantities that the abstract, text, tables, captions or SI give differently. */
export function NumbersDialog({ project, documents, beforeStart, onGoTo, onClose }: Props) {
  const [picked, setPicked] = useState<string[]>(() => last.get(project)?.documents.filter((d) => documents.includes(d)) ?? documents);
  const [issues, setIssues] = useState(() => last.get(project)?.issues ?? null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ctrl = useRef<AbortController | null>(null);
  useEffect(() => () => ctrl.current?.abort(), []);

  const check = async () => {
    const c = (ctrl.current = new AbortController());
    setBusy(true);
    setError(null);
    try {
      await beforeStart();
      const found = await api.checkNumbers(project, picked, c.signal);
      last.set(project, { documents: picked, issues: found });
      setIssues(found);
    } catch (e) {
      if (!c.signal.aborted) setError((e as Error).message);
    }
    if (ctrl.current === c) setBusy(false);
  };

  return (
    <Dialog
      title="Check the numbers"
      wide
      onClose={onClose}
      footer={
        <>
          <span className="footer-note">The AI reads the documents; your text isn’t changed.</span>
          {busy ? <button onClick={() => ctrl.current?.abort()}>Stop</button> : <button onClick={onClose}>Close</button>}
          <button className="primary" onClick={() => void check()} disabled={busy || !picked.length}>
            {busy ? 'Checking…' : issues ? 'Check again' : 'Check'}
          </button>
        </>
      }
    >
      <p className="hint">Finds quantities that the abstract, text, tables, captions or supporting information give differently, and percentages that don’t follow from their values.</p>
      {documents.length > 1 && (
        <div className="field">
          <span>Compare across</span>
          {documents.map((d) => (
            <label key={d} className="check">
              <input type="checkbox" checked={picked.includes(d)} disabled={busy} onChange={(e) => setPicked(documents.filter((x) => (x === d ? e.target.checked : picked.includes(x))))} /> {d}
            </label>
          ))}
        </div>
      )}
      {error && <p className="form-error">{error}</p>}
      {busy && (
        <p className="muted">
          <span className="spinner" /> Reading every number, then checking each difference once more. This takes a few minutes.
        </p>
      )}
      {!busy && issues && !issues.length && (
        <ul className="checks">
          <li className="ok">
            <span className="ico">✓</span>
            <span>No quantity was found that is given differently.</span>
          </li>
        </ul>
      )}
      {!busy &&
        issues?.map((i, n) => (
          <section key={n} className={`number-issue ${i.kind}`}>
            <h4>
              {i.quantity} <span className="number-kind">{i.kind === 'conflict' ? 'Doesn’t agree' : 'Written differently'}</span>
            </h4>
            <p>{i.reason}</p>
            <ul>
              {i.places.map((p, k) => (
                <li key={k}>
                  <button className="link" onClick={() => onGoTo(p)}>
                    {p.file}:{p.line}
                  </button>
                  <b>{p.value}</b>
                  <span className="muted">{readable(p.quote)}</span>
                </li>
              ))}
            </ul>
          </section>
        ))}
    </Dialog>
  );
}
