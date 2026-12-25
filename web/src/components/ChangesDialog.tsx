import { useEffect, useState } from 'react';
import { api, type ChangePoint, type ChangesResult } from '../api';
import { Dialog, useAsyncAction } from './Dialog';
import { KIND, when } from './HistoryDialog';

interface Props {
  project: string;
  /** .tex files that are documents of their own; the main file first */
  documents: string[];
  beforeStart: () => Promise<void>;
  /** Shows the PDF made */
  onDone: (r: ChangesResult) => Promise<void>;
  onClose: () => void;
}

/** A PDF with what changed since an earlier version in blue and red, as reviewers ask for. */
export function ChangesDialog({ project, documents, beforeStart, onDone, onClose }: Props) {
  const [main, setMain] = useState(documents[0]);
  const [source, setSource] = useState<'version' | 'file'>('version');
  const [points, setPoints] = useState<ChangePoint[] | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const others = documents.filter((d) => d !== main);
  const [file, setFile] = useState('');
  const load = useAsyncAction();
  const make = useAsyncAction();
  const other = others.includes(file) ? file : (others[0] ?? '');

  const idOf = (p: ChangePoint) => `${p.file}/${p.id}`;
  useEffect(() => {
    let cancelled = false;
    setPoints(null);
    setPicked(null);
    void load.run(async () => {
      await beforeStart();
      const next = await api.changePoints(project, main);
      if (!cancelled) setPoints(next);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project, main]);

  const point = points?.find((p) => idOf(p) === picked);
  const ready = source === 'version' ? !!point : !!other;
  const create = () =>
    make.run(async () => {
      await beforeStart();
      const r = await api.makeChanges(project, main, source === 'version' ? { time: point!.time } : { file: other });
      await onDone(r);
    });

  return (
    <Dialog
      title="PDF with marked changes"
      wide
      onClose={onClose}
      footer={
        <>
          <span className="footer-note">Added text is blue; deleted text is red and struck through. Your files aren’t changed.</span>
          <button onClick={onClose}>Cancel</button>
          <button className="primary" onClick={create} disabled={make.busy || !ready}>
            {make.busy ? 'Making the PDF…' : 'Make the PDF'}
          </button>
        </>
      }
    >
      {documents.length > 1 && (
        <label className="field">
          <span>Document</span>
          <select value={main} onChange={(e) => setMain(e.target.value)} disabled={make.busy}>
            {documents.map((d) => (
              <option key={d}>{d}</option>
            ))}
          </select>
        </label>
      )}
      <div className="field">
        <span>Compare the current text with</span>
        <div className="drive-tabs">
          <button className={`tab${source === 'version' ? ' on' : ''}`} onClick={() => setSource('version')}>
            An earlier version
          </button>
          <button className={`tab${source === 'file' ? ' on' : ''}`} onClick={() => setSource('file')} disabled={!others.length} title={others.length ? undefined : 'There’s no other document in the project'}>
            Another .tex file
          </button>
        </div>
      </div>
      {(load.error || make.error) && <p className="form-error">{make.error ?? load.error}</p>}
      {source === 'file' ? (
        <label className="field">
          <span>The earlier text</span>
          <select value={other} onChange={(e) => setFile(e.target.value)}>
            {others.map((d) => (
              <option key={d}>{d}</option>
            ))}
          </select>
        </label>
      ) : !points ? (
        !load.error && <p className="muted">Loading…</p>
      ) : !points.length ? (
        <p className="muted">There’s no earlier version yet: SynTeX keeps one each time the file is saved. To compare with a version you have elsewhere, upload it to the project and pick “Another .tex file”.</p>
      ) : (
        <>
          <p className="hint">Pick the version you submitted. The whole paper is taken as it was at that moment. “Save version now” in a file’s History makes one you’ll find again.</p>
          <ul className="history-list changes-list">
            {points.map((p) => (
              <li key={idOf(p)} className={idOf(p) === picked ? 'active' : ''} onClick={() => setPicked(idOf(p))} onDoubleClick={() => !make.busy && picked === idOf(p) && void create()}>
                <span>{when(p.time)}</span>
                <span className={`history-kind ${p.kind}`}>{KIND[p.kind]}</span>
                <span className="muted">{p.file}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </Dialog>
  );
}
