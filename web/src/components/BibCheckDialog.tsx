import { useEffect, useMemo, useRef, useState } from 'react';
import type { BibIssue, BibIssueKind, BibReport } from '../../../shared/bibCheck.ts';
import { api, type OnlineIssue } from '../api';
import { Dialog, useAsyncAction } from './Dialog';

/** An entry to look up, with its place */
export interface LookUp {
  file: string;
  line: number;
  key: string;
  entry: Parameters<typeof api.checkReference>[0];
}
type Found = LookUp & { issue: OnlineIssue; fixed?: boolean };

interface Props {
  /** Checks the texts as they are now */
  check: () => BibReport;
  onGoTo: (file: string, line: number) => void;
  /** Takes entries out of their .bib files */
  onRemove: (issues: BibIssue[]) => Promise<void>;
  /** The cited entries as they are now */
  toLookUp: () => LookUp[];
  /** Puts an entry right with what its publisher says */
  onFix: (at: LookUp, issue: OnlineIssue) => Promise<void>;
  onClose: () => void;
}

/** The registries turn away requests that come too fast */
const AT_ONCE = 2;
const ONLINE_LEVEL: Record<OnlineIssue['kind'], 'error' | 'warning' | 'info'> = { retracted: 'error', notice: 'warning', published: 'warning', differs: 'warning', doi: 'info' };
const RANK: OnlineIssue['kind'][] = ['retracted', 'notice', 'published', 'differs', 'doi'];

const GROUPS: [BibIssueKind, string, string][] = [
  ['missing', 'Cited, but not in the list', 'These are printed as “?” in the PDF.'],
  ['repeated', 'Same key twice', ''],
  ['twice', 'Same work twice', 'Found by DOI, or by title and year.'],
  ['format', 'Mistakes in the entries', ''],
  ['fields', 'Incomplete entries', ''],
  ['unused', 'Never cited', 'Harmless: BibTeX leaves them out of the paper.'],
];

/** The reference list checked against the paper, and, when asked, against what the publishers registered. */
export function BibCheckDialog({ check, onGoTo, onRemove, toLookUp, onFix, onClose }: Props) {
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

  // --- Online ---
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [online, setOnline] = useState<{ issues: Found[]; checked: number; unknown: string[]; failed: string[]; problem: string } | null>(null);
  const ctrl = useRef<AbortController | null>(null);
  useEffect(() => () => ctrl.current?.abort(), []);
  const lookUp = async () => {
    const c = (ctrl.current = new AbortController());
    const queue = toLookUp();
    const total = queue.length;
    const result = { issues: [] as Found[], checked: 0, unknown: [] as string[], failed: [] as string[], problem: '' };
    setProgress({ done: 0, total });
    setOnline(null);
    let done = 0;
    const work = async () => {
      for (let at = queue.shift(); at && !c.signal.aborted; at = queue.shift()) {
        const here = at;
        try {
          const r = await api.checkReference(here.entry, c.signal);
          result.checked++;
          if (!r.found && !r.issues.length) result.unknown.push(here.key);
          result.issues.push(...r.issues.map((issue) => ({ ...here, issue })));
        } catch (e) {
          if (c.signal.aborted) break;
          result.failed.push(here.key);
          result.problem = (e as Error).message;
        }
        setProgress({ done: ++done, total });
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, work));
    result.issues.sort((a, b) => RANK.indexOf(a.issue.kind) - RANK.indexOf(b.issue.kind));
    if (ctrl.current !== c) return;
    setOnline(result);
    setProgress(null);
  };
  const fix = (f: Found) =>
    run(async () => {
      await onFix(f, f.issue);
      setOnline((o) => o && { ...o, issues: o.issues.map((x) => (x === f ? { ...x, fixed: true } : x)) });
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
          {progress ? (
            <button onClick={() => ctrl.current?.abort()}>
              <span className="spinner" /> {progress.done}/{progress.total} · Stop
            </button>
          ) : (
            <button onClick={() => void lookUp()} disabled={!report.cited} title="Looks each cited work up at Crossref and arXiv: retractions, preprints published since, wrong years, volumes and pages. Only DOIs, arXiv numbers and titles are sent.">
              Check online
            </button>
          )}
          <button onClick={() => setRound((r) => r + 1)}>Check again</button>
          <button className="primary" onClick={onClose}>
            Close
          </button>
        </>
      }
    >
      {error && <p className="form-error">{error}</p>}
      {online && (
        <section className="bib-group">
          <h4 className="dialog-section">
            Online <span className="count">{online.checked} looked up</span>
          </h4>
          <ul className="checks">
            {!online.issues.length && online.checked > 0 && (
              <li className="ok">
                <span className="ico">✓</span>
                <span>None is retracted, and the entries agree with what the publishers registered.</span>
              </li>
            )}
            {online.issues.map((f, n) => (
              <li key={n} className={f.fixed ? 'ok' : ONLINE_LEVEL[f.issue.kind]}>
                <span className="ico">{f.fixed ? '✓' : { error: '✕', warning: '!', info: 'i' }[ONLINE_LEVEL[f.issue.kind]]}</span>
                <span className="bib-issue">
                  <button className="link" onClick={() => onGoTo(f.file, f.line)} title={`Go to ${f.file}`}>
                    {f.key}
                  </button>{' '}
                  {f.issue.message}{' '}
                  {f.issue.url && (
                    <a href={f.issue.url} target="_blank" rel="noreferrer">
                      Page ↗
                    </a>
                  )}
                </span>
                {!f.fixed && (f.issue.fields || f.issue.replaceWith) && (
                  <button className="link" disabled={busy} onClick={() => void fix(f)} title={f.issue.replaceWith ? 'Take the published version’s data; the key, title and authors stay' : `Set the ${Object.keys(f.issue.fields!).join(', ')} in the .bib file`}>
                    {f.issue.replaceWith ? 'Use the published one' : f.issue.kind === 'doi' ? 'Add it' : 'Correct it'}
                  </button>
                )}
              </li>
            ))}
          </ul>
          {online.unknown.length > 0 && <p className="hint">Not found there (books, theses and programs often aren’t): {online.unknown.join(', ')}</p>}
          {online.failed.length > 0 && <p className="hint">Couldn’t be looked up ({online.problem}): {online.failed.join(', ')}</p>}
        </section>
      )}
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
