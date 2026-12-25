import { useEffect, useRef, useState } from 'react';
import { normalizeDoi, type BibEntry } from '../../../shared/bibtex.ts';
import { api, type DoiResult } from '../api';
import { Dialog, useAsyncAction } from './Dialog';

interface Props {
  bibFiles: string[];
  /** All .bib entries in the project (including unsaved changes). */
  entries: { file: string; entry: BibEntry }[];
  canCite: boolean;
  onAdd: (bibPath: string, bibtex: string, key: string, cite: boolean) => Promise<void>;
  onCite: (key: string) => void;
  onClose: () => void;
}

export function DoiDialog({ bibFiles, entries, canCite, onAdd, onCite, onClose }: Props) {
  const [doi, setDoi] = useState('');
  const [target, setTarget] = useState(bibFiles[0] ?? 'refs.bib');
  const [result, setResult] = useState<DoiResult | null>(null);
  const { busy, error, setError, run } = useAsyncAction();
  const input = useRef<HTMLInputElement>(null);
  const reqId = useRef(0);

  useEffect(() => input.current?.focus(), []);

  const normalized = normalizeDoi(doi);
  const duplicate = normalized
    ? entries.find((e) => e.entry.fields.doi?.value.toLowerCase() === normalized.toLowerCase())
    : undefined;

  const fetchIt = () => {
    if (busy) return;
    const id = ++reqId.current;
    void run(async () => {
      setResult(null);
      if (!normalized) throw new Error('Not a valid DOI. Example: 10.1103/PhysRev.47.777 or https://doi.org/…');
      if (duplicate) return;
      const fetched = await api.doi(normalized, entries.map((e) => e.entry.key));
      if (id === reqId.current) setResult(fetched);
    });
  };

  const add = (cite: boolean) => result && run(() => onAdd(target, result.bibtex, result.key, cite).then(onClose));

  return (
    <Dialog
      title="Add reference from DOI"
      onClose={onClose}
      wide
      footer={
        result ? (
          <>
            <button onClick={onClose}>Cancel</button>
            <button onClick={() => add(false)} disabled={busy}>
              Add to {target}
            </button>
            {canCite && (
              <button className="primary" onClick={() => add(true)} disabled={busy}>
                Add and cite
              </button>
            )}
          </>
        ) : (
          <>
            <button onClick={onClose}>Close</button>
            <button className="primary" onClick={fetchIt} disabled={busy || !doi.trim()}>
              {busy ? 'Fetching…' : 'Fetch'}
            </button>
          </>
        )
      }
    >
      <label className="field">
        <span>DOI or doi.org link</span>
        <input
          ref={input}
          value={doi}
          placeholder="10.1103/PhysRev.47.777"
          onChange={(e) => {
            reqId.current += 1;
            setDoi(e.target.value);
            setResult(null);
            setError(null);
          }}
          onKeyDown={(e) => e.key === 'Enter' && !busy && !result && doi.trim() && fetchIt()}
        />
      </label>
      {bibFiles.length > 1 && (
        <label className="field">
          <span>Target .bib file</span>
          <select value={target} onChange={(e) => setTarget(e.target.value)}>
            {bibFiles.map((b) => (
              <option key={b}>{b}</option>
            ))}
          </select>
        </label>
      )}
      {bibFiles.length === 0 && <p className="hint">The project has no .bib file; refs.bib will be created.</p>}

      {duplicate && (
        <div className="notice">
          This DOI is already in <b>{duplicate.file}</b> with the key <code>{duplicate.entry.key}</code>.{' '}
          {canCite && (
            <button
              className="link"
              onClick={() => {
                onCite(duplicate.entry.key);
                onClose();
              }}
            >
              Cite it
            </button>
          )}
        </div>
      )}
      {error && <p className="form-error">{error}</p>}
      {result && (
        <>
          <p className="hint">
            Key: <code>{result.key}</code>. Once added, cite it in the text with <code>\cite{`{${result.key}}`}</code>.
          </p>
          <pre className="snippet">{result.bibtex}</pre>
        </>
      )}
    </Dialog>
  );
}
