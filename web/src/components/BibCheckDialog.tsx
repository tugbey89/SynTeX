import { useMemo, useState } from 'react';
import type { BibIssue, BibIssueKind, BibReport } from '../../../shared/bibCheck.ts';
import { Dialog, useAsyncAction } from './Dialog';

interface Props {
  /** Checks the texts as they are now */
  check: () => BibReport;
  onGoTo: (file: string, line: number) => void;
  /** Takes entries out of their .bib files */
  onRemove: (issues: BibIssue[]) => Promise<void>;
  onClose: () => void;
}

const GROUPS: [BibIssueKind, string, string][] = [
  ['missing', 'Cited, but not in the list', 'These are printed as “?” in the PDF.'],
  ['repeated', 'Same key twice', ''],
  ['twice', 'Same work twice', 'Found by DOI, or by title and year.'],
  ['format', 'Mistakes in the entries', ''],
  ['fields', 'Incomplete entries', ''],
  ['unused', 'Never cited', 'Harmless: BibTeX leaves them out of the paper.'],
];

/** The reference list checked against the paper, without AI or a connection. */
export function BibCheckDialog({ check, onGoTo, onRemove, onClose }: Props) {
  const [round, setRound] = useState(0);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const report = useMemo(check, [round]);
  const [asking, setAsking] = useState(false);
  const { busy, error, run } = useAsyncAction();
  const remove = (issues: BibIssue[]) =>
    run(async () => {
      await onRemove(issues);
      setAsking(false);
      setRound((r) => r + 1);
    });
  const unused = report.issues.filter((i) => i.kind === 'unused');
  const problems = report.issues.length - unused.length;

  return (
    <Dialog
      title="Check the references"
      wide
      onClose={onClose}
      footer={
        <>
          <span className="footer-note">
            {report.entries} {report.entries === 1 ? 'entry' : 'entries'}, {report.cited} cited · {report.files.join(', ') || 'no .bib file'}
          </span>
          <button onClick={() => setRound((r) => r + 1)}>Check again</button>
          <button className="primary" onClick={onClose}>
            Close
          </button>
        </>
      }
    >
      {error && <p className="form-error">{error}</p>}
      {!problems && (
        <ul className="checks">
          <li className="ok">
            <span className="ico">✓</span>
            <span>{report.entries ? 'Every citation has its entry, and the entries are complete.' : 'There are no references to check yet.'}</span>
          </li>
        </ul>
      )}
      {GROUPS.map(([kind, title, hint]) => {
        const items = report.issues.filter((i) => i.kind === kind);
        if (!items.length) return null;
        return (
          <section key={kind} className="bib-group">
            <h4 className="dialog-section">
              {title} <span className="count">{items.length}</span>
              {kind === 'unused' &&
                (asking ? (
                  <span className="bib-confirm">
                    <button className="danger" disabled={busy} onClick={() => void remove(items)}>
                      Remove {items.length === 1 ? 'it' : `all ${items.length}`}
                    </button>
                    <button onClick={() => setAsking(false)}>Keep</button>
                  </span>
                ) : (
                  <button className="link" onClick={() => setAsking(true)}>
                    Remove {items.length === 1 ? 'it' : 'all'}…
                  </button>
                ))}
            </h4>
            {hint && <p className="hint">{hint}</p>}
            <ul className="checks">
              {items.map((i, n) => (
                <li key={n} className={i.level}>
                  <span className="ico">{i.level === 'error' ? '✕' : i.level === 'warning' ? '!' : 'i'}</span>
                  <span className="bib-issue">
                    <button className="link" onClick={() => onGoTo(i.file, i.line)} title={`Go to ${i.file}, line ${i.line}`}>
                      {i.key}
                    </button>{' '}
                    {i.message}
                  </span>
                  {i.entry && (
                    <button className="link" disabled={busy} onClick={() => void remove([i])} title="Take the entry out of the .bib file (its earlier text stays in the file’s History)">
                      Remove
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </Dialog>
  );
}
