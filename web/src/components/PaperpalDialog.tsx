import { useEffect, useState } from 'react';
import { api, type PaperpalCheckKey, type PaperpalRun, type PaperpalStatus } from '../api';
import { wordCount } from '../lib/assistChat';
import { readPdfText } from '../lib/sourceText';
import { Dialog, useAsyncAction } from './Dialog';
import { when } from './HistoryDialog';

interface Props {
  project: string;
  /** .tex files that are documents of their own; the main file first */
  documents: string[];
  /** Saves unsaved typing, so the PDF has it */
  beforeStart: () => Promise<void>;
  onClose: () => void;
}

const CHECKS: { key: PaperpalCheckKey; label: string; hint: string }[] = [
  { key: 'plagiarism', label: 'Similarity', hint: 'How much of the text matches published work, with a report of the matches' },
  { key: 'references', label: 'References', hint: 'Problems in the reference list, such as age and missing DOIs. “Check the references” in SynTeX uses none of your words.' },
  { key: 'journal', label: 'Journal requirements', hint: 'What journals commonly ask for: statements, counts, figures. With Paperpal Pro also an AI peer review.' },
];
const labelOf = (key: string, other = key) => CHECKS.find((c) => c.key === key)?.label ?? other;
const number = (n: number) => n.toLocaleString('en-US');

const POLL_MS = 8000;

/** Sends the compiled PDF to the user's Paperpal account and shows what its checks found. */
export function PaperpalDialog({ project, documents, beforeStart, onClose }: Props) {
  const [status, setStatus] = useState<PaperpalStatus | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [main, setMain] = useState(documents[0]);
  const [checks, setChecks] = useState<PaperpalCheckKey[]>(['plagiarism']);
  /** The PDF that will be sent: its words, or null while it's being made */
  const [pdf, setPdf] = useState<{ words: number; clean: boolean } | null>(null);
  const [run, setRun] = useState<PaperpalRun | null>(null);
  const account = useAsyncAction();
  const prepare = useAsyncAction();
  const send = useAsyncAction();
  const [pollError, setPollError] = useState<string | null>(null);
  const connected = !!status?.connected;

  useEffect(() => {
    void account.run(async () => setStatus(await api.paperpalStatus()));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // While the sign-in page is open in the browser, check every 2 seconds whether it's done.
  useEffect(() => {
    if (!waiting) return;
    let live = true;
    const id = window.setInterval(async () => {
      const s = await api.paperpalStatus().catch(() => null);
      if (!live || !s?.connected) return;
      setStatus(s);
      setWaiting(false);
    }, 2000);
    return () => {
      live = false;
      window.clearInterval(id);
    };
  }, [waiting]);

  // The PDF is made anew, so what is counted here and sent is the current text.
  useEffect(() => {
    if (!connected) return;
    const stop = new AbortController();
    setPdf(null);
    void prepare.run(async () => {
      await beforeStart();
      const r = await api.compile(project, main);
      if (!r.pdf) throw new Error('The paper doesn’t compile, so there’s no PDF to send. The errors are in the log after Compile.');
      const pages = await readPdfText(api.pdfUrl(project, main, Date.now()), stop.signal);
      if (!stop.signal.aborted) setPdf({ words: wordCount(pages.join(' ')), clean: r.ok });
    });
    return () => stop.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected, project, main]);

  // The last result of this document, asked again while the checks run.
  const running = !!run?.running;
  useEffect(() => {
    let live = true;
    let timer = 0;
    const ask = async () => {
      let again = running;
      try {
        const { run: next } = await api.paperpalRun(project, main);
        if (!live) return;
        setPollError(null);
        setRun(next);
        again = !!next?.running;
        if (running && !again) setStatus(await api.paperpalStatus());
      } catch (e) {
        if (live) setPollError((e as Error).message);
      }
      if (live && again) timer = window.setTimeout(ask, POLL_MS);
    };
    timer = window.setTimeout(ask, running ? POLL_MS : 0);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [project, main, running, run?.id]);

  const connect = () =>
    account.run(async () => {
      const { url } = await api.paperpalConnect();
      // In the desktop app this opens the system browser.
      window.open(url, '_blank', 'noopener');
      setWaiting(true);
    });

  const disconnect = () =>
    account.run(async () => {
      await api.paperpalDisconnect();
      setStatus(await api.paperpalStatus());
    });

  const start = () =>
    send.run(async () => {
      const next = await api.paperpalStart(project, main, checks);
      setRun(next);
      setStatus(await api.paperpalStatus());
    });

  const toggle = (key: PaperpalCheckKey, on: boolean) => setChecks((list) => (on ? [...list, key] : list.filter((k) => k !== key)));
  const short = pdf ? checks.filter((k) => (status?.quota[k]?.remaining ?? Infinity) < pdf.words) : [];

  return (
    <Dialog
      title="Check with Paperpal"
      wide
      onClose={onClose}
      footer={
        <>
          <span className="footer-note">
            {connected ? 'Sends the PDF to your Paperpal account, where it’s listed with your documents. Nothing is sent before you press the button.' : 'Nothing is sent when you connect.'}
          </span>
          <button onClick={onClose}>Close</button>
          {connected && (
            <button className="primary" onClick={start} disabled={send.busy || prepare.busy || !pdf || !checks.length || running}>
              {send.busy ? 'Sending the PDF…' : running ? 'Checking…' : 'Send to Paperpal'}
            </button>
          )}
        </>
      }
    >
      {account.error && <p className="form-error">{account.error}</p>}
      {!status ? (
        !account.error && <p className="muted">Loading…</p>
      ) : !connected ? (
        <>
          <p>Paperpal checks the PDF for similarity with published work, problems in the references and common journal requirements. It uses your own Paperpal account and its monthly words.</p>
          <div className="paperpal-account">
            <button className="primary" onClick={connect} disabled={account.busy}>
              {waiting ? 'Open the sign-in page again' : 'Connect Paperpal account'}
            </button>
            {waiting && <span className="muted">Waiting for you to sign in in your browser…</span>}
          </div>
        </>
      ) : (
        <>
          {documents.length > 1 && (
            <label className="field">
              <span>Document</span>
              <select
                value={main}
                onChange={(e) => {
                  setRun(null);
                  setPollError(null);
                  setMain(e.target.value);
                }}
                disabled={send.busy}
              >
                {documents.map((d) => (
                  <option key={d}>{d}</option>
                ))}
              </select>
            </label>
          )}
          <div className="option-list">
            {CHECKS.map((c) => {
              const q = status.quota[c.key];
              return (
                <label key={c.key}>
                  <input type="checkbox" checked={checks.includes(c.key)} disabled={send.busy || running} onChange={(e) => toggle(c.key, e.target.checked)} />
                  <span>
                    {c.label}
                    <small>{c.hint}</small>
                    {q && (
                      <small>
                        {number(q.remaining)} of {number(q.total)} words left when last checked{q.renewed ? `; renews ${q.renewed}` : ''}
                      </small>
                    )}
                  </span>
                </label>
              );
            })}
          </div>
          {prepare.error ? (
            <p className="form-error">{prepare.error}</p>
          ) : (
            <p className="paperpal-words">
              {pdf ? (
                <>
                  The PDF has about <b>{number(pdf.words)} words</b>, references and captions included. Similarity and references each use that many of your words.
                  {!pdf.clean && ' It was made with errors; look at it before you send it.'}
                </>
              ) : (
                <span className="muted">Making the PDF and counting its words…</span>
              )}
            </p>
          )}
          {!!short.length && <p className="paperpal-short">You may not have enough words left for: {short.map((k) => labelOf(k)).join(', ')}.</p>}
          {send.error && <p className="form-error">{send.error}</p>}
          <p className="hint">
            <button className="link" onClick={disconnect} disabled={account.busy || send.busy}>
              Disconnect from Paperpal
            </button>
          </p>
        </>
      )}
      {run && (
        <>
          <h4 className="dialog-section">
            {run.running ? 'Checking' : 'Last result'} <span className="muted">· PDF sent {when(run.at)}</span>
          </h4>
          {(pollError ?? run.problem) && <p className="form-error">{pollError ?? run.problem}</p>}
          {run.checks.map((c) => (
            <div key={c.key} className={`paperpal-check ${c.status}`}>
              <h4>{labelOf(c.key, c.label)}</h4>
              {c.status === 'queued' || c.status === 'running' ? (
                <p className="muted">{run.running ? 'Being checked; you can close this window meanwhile.' : 'Not finished.'}</p>
              ) : (
                <>
                  <p>{c.summary || (c.status === 'complete' ? 'Done.' : 'Paperpal couldn’t finish this check.')}</p>
                  {!!c.findings.length && (
                    <ul>
                      {c.findings.map((f, i) => (
                        <li key={i}>{f}</li>
                      ))}
                    </ul>
                  )}
                  {c.report && (
                    <button className="link" onClick={() => window.open(c.report!, '_blank', 'noopener')}>
                      Open the full report
                    </button>
                  )}
                </>
              )}
            </div>
          ))}
          {run.blocked.map((b) => (
            <div key={b.key} className="paperpal-check unavailable">
              <h4>{labelOf(b.key)}</h4>
              <p>Not run: {b.reason}</p>
            </div>
          ))}
        </>
      )}
    </Dialog>
  );
}
