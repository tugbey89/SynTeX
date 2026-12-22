import { useEffect, useState } from 'react';
import { api, type PackageOptions, type PackagePlan, type PackageResult } from '../api';
import { Dialog, useAsyncAction } from './Dialog';

interface Props {
  project: string;
  /** .tex files that are documents of their own; the main file first */
  documents: string[];
  /** Saves unsaved changes: the package is made from the files on disk */
  beforeCheck: () => Promise<void>;
  onGoTo: (file: string, line?: number) => void;
  onDone: (r: PackageResult) => Promise<void>;
  /** Shows a file of the project in the file manager (desktop app) */
  onShow?: (full: string) => void;
  onClose: () => void;
}

const OPTIONS: [keyof PackageOptions, string, string][] = [
  ['oneFile', 'One .tex file', 'Text brought in with \\input and \\include goes into the main file.'],
  ['stripComments', 'Remove comments', 'Notes and old text behind % don’t go to the journal. Your own files keep them.'],
  ['inlineBib', 'Reference list inside the .tex', 'For journals that don’t take .bib or .bbl files.'],
  ['withPdf', 'Add the PDF', 'Leave it off for arXiv, which makes its own.'],
];
const SAVED = 'syntex.package';

export const fileSize = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

function savedOptions(): PackageOptions {
  try {
    return { oneFile: true, stripComments: true, ...JSON.parse(localStorage.getItem(SAVED) ?? '{}') };
  } catch {
    return { oneFile: true, stripComments: true };
  }
}

/** The .zip for a journal or arXiv: what goes in, what's wrong with it, and the package itself. */
export function SubmissionDialog({ project, documents, beforeCheck, onGoTo, onDone, onShow, onClose }: Props) {
  const [main, setMain] = useState(documents[0]);
  const [options, setOptions] = useState(savedOptions);
  const [plan, setPlan] = useState<PackagePlan | null>(null);
  const [result, setResult] = useState<PackageResult | null>(null);
  const check = useAsyncAction();
  const make = useAsyncAction();

  useEffect(() => {
    let cancelled = false;
    setResult(null);
    void check.run(async () => {
      await beforeCheck();
      const p = await api.submissionCheck(project, main, options);
      if (!cancelled) setPlan(p);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project, main, options]);

  const set = (key: keyof PackageOptions, on: boolean) => {
    const next = { ...options, [key]: on };
    setOptions(next);
    localStorage.setItem(SAVED, JSON.stringify(next));
  };

  const create = () =>
    make.run(async () => {
      await beforeCheck();
      const r = await api.createSubmission(project, main, options);
      setPlan(r);
      setResult(r);
      await onDone(r);
    });

  const shown = plan;
  const errors = shown?.checks.filter((c) => c.level === 'error').length ?? 0;

  return (
    <Dialog
      title="Submission package"
      wide
      onClose={onClose}
      footer={
        <>
          <span className="footer-note">{make.busy ? 'Compiling the paper, then the package on its own…' : 'A .zip in the project folder with the files the paper uses.'}</span>
          <button onClick={onClose}>Close</button>
          <button className="primary" onClick={create} disabled={make.busy || check.busy || !plan}>
            {make.busy ? 'Making the package…' : result ? 'Make it again' : 'Make the package'}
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
      <div className="option-list">
        {OPTIONS.map(([key, label, hint]) => (
          <label key={key}>
            <input type="checkbox" checked={!!options[key]} disabled={make.busy} onChange={(e) => set(key, e.target.checked)} />
            <span>
              {label}
              <small>{hint}</small>
            </span>
          </label>
        ))}
      </div>
      {(check.error || make.error) && <p className="form-error">{make.error ?? check.error}</p>}
      {result && (
        <div className={`notice package-result${result.test.ok ? ' good' : ' bad'}`}>
          <b>
            {result.path} ({fileSize(result.size)})
          </b>{' '}
          {result.test.ok ? 'is ready. It compiles on its own, without the rest of the project.' : 'was made, but it doesn’t compile on its own:'}
          {!result.test.ok && (
            <ul>
              {result.test.problems.slice(0, 5).map((p, i) => (
                <li key={i}>{p}</li>
              ))}
            </ul>
          )}
          {onShow && (
            <button className="link" onClick={() => onShow(result.full)}>
              Show in folder
            </button>
          )}
        </div>
      )}
      {shown && (
        <>
          <h4 className="dialog-section">{errors ? `${errors} ${errors === 1 ? 'problem' : 'problems'} to fix first` : 'Checks'}</h4>
          <ul className="checks">
            {shown.checks.map((c, i) => (
              <li key={i} className={c.level}>
                <span className="ico">{c.level === 'error' ? '✕' : c.level === 'warning' ? '!' : 'i'}</span>
                <span>
                  {c.message}{' '}
                  {c.file && (
                    <button className="link" onClick={() => onGoTo(c.file!, c.line)}>
                      {c.file}
                      {c.line ? `:${c.line}` : ''}
                    </button>
                  )}
                </span>
              </li>
            ))}
            {!errors && (
              <li className="ok">
                <span className="ico">✓</span>
                <span>All figures, files, citations and references the paper uses are there.</span>
              </li>
            )}
          </ul>
          <details className="package-files">
            <summary>
              {shown.files.length} {shown.files.length === 1 ? 'file' : 'files'} in {shown.zip}
            </summary>
            <ul>
              {shown.files.map((f) => (
                <li key={f.name}>
                  <code>{f.name}</code> <span className="muted">{fileSize(f.size)}</span>
                </li>
              ))}
            </ul>
          </details>
        </>
      )}
      {!shown && !check.error && <p className="muted">Checking the paper…</p>}
    </Dialog>
  );
}
