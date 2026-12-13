import { useEffect, useState } from 'react';
import { api, type UpdateStatus } from '../api';
import { desktop } from '../desktop';
import { Dialog, useAsyncAction } from './Dialog';

interface Props {
  /** The last check's answer; without it (or with `recheck`) the dialog checks now */
  status?: UpdateStatus | null;
  recheck?: boolean;
  /** Saves open files before installing */
  beforeUpdate: () => Promise<void>;
  onStatus: (s: UpdateStatus) => void;
  onClose: () => void;
}

/** "Check for Updates…": what's new, and installing it (git checkout) or a download link (installed app). */
export function UpdateDialog({ status: initial, recheck, beforeUpdate, onStatus, onClose }: Props) {
  const [status, setStatus] = useState<UpdateStatus | null>(recheck ? null : (initial ?? null));
  const [done, setDone] = useState<{ from: string; to: string } | null>(null);
  const check = useAsyncAction();
  const install = useAsyncAction();

  const checkNow = () =>
    check.run(async () => {
      const s = await api.updateStatus(true);
      setStatus(s);
      onStatus(s);
    });

  useEffect(() => {
    if (!status) void checkNow();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const update = () =>
    install.run(async () => {
      await beforeUpdate();
      const r = await api.applyUpdate();
      setDone(r);
      // Installed: no longer "available" here or in the top bar.
      if (status) onStatus({ ...status, current: r.to, available: false, behind: 0, commits: [], canApply: false });
      if (desktop?.restart) await desktop.restart();
    });

  const s = status;
  return (
    <Dialog
      title="Check for updates"
      onClose={install.busy ? () => {} : onClose}
      footer={
        <>
          {!done && (
            <button onClick={checkNow} disabled={check.busy || install.busy}>
              {check.busy ? 'Checking…' : 'Check again'}
            </button>
          )}
          <span className="grow" />
          {s?.available && s.kind === 'git' && !done && (
            <button className="primary" disabled={!s.canApply || install.busy || check.busy} onClick={update}>
              {install.busy ? 'Updating…' : desktop?.restart ? 'Update and restart' : 'Update'}
            </button>
          )}
          {s?.available && s.kind === 'release' && s.url && (
            <button className="primary" onClick={() => window.open(s.url, '_blank', 'noopener')}>
              Download {s.latest}
            </button>
          )}
          <button onClick={onClose} disabled={install.busy}>
            Close
          </button>
        </>
      }
    >
      <div className="update-dialog">
        {!s && check.busy && <p className="hint">Checking for a new version…</p>}
        {s && (
          <p className="hint">
            This copy: {s.kind === 'git' ? <code>{s.current}</code> : s.current}
            {s.branch && (
              <>
                {' '}
                on branch <code>{s.branch}</code>
              </>
            )}
            {' · checked '}
            {new Date(s.checkedAt).toLocaleTimeString()}
          </p>
        )}
        {s?.error && <p className="form-error">{s.error}</p>}
        {s && !s.error && !s.available && !done && <p>SynTeX is up to date.</p>}
        {s?.available && s.kind === 'git' && !done && (
          <>
            <p>
              <b>
                {s.behind} new change{s.behind === 1 ? '' : 's'}
              </b>{' '}
              {s.behind === 1 ? 'is' : 'are'} available:
            </p>
            <ul className="update-commits">
              {s.commits.map((c) => (
                <li key={c.sha}>
                  <code>{c.sha}</code> {c.subject}
                </li>
              ))}
              {s.behind > s.commits.length && <li className="muted">… and {s.behind - s.commits.length} more</li>}
            </ul>
            {s.blockedBy ? (
              <p className="form-error">{s.blockedBy}</p>
            ) : (
              <p className="hint">
                Your open files are saved first. SynTeX then downloads the changes, installs new packages if needed and
                rebuilds itself (this can take a minute){desktop?.restart ? ', then restarts' : ''}. Your projects aren't touched.
              </p>
            )}
          </>
        )}
        {s?.available && s.kind === 'release' && (
          <p>
            SynTeX <b>{s.latest}</b> is available (you have {s.current}). Download and install it; your projects and
            settings stay.
          </p>
        )}
        {install.busy && <p className="hint">Updating… don't close SynTeX.</p>}
        {done && !desktop?.restart && (
          <p>
            Updated from <code>{done.from}</code> to <code>{done.to}</code>. Reload this page; if you started SynTeX's server
            yourself (npm start), restart it first.
          </p>
        )}
        {install.error && <p className="form-error">{install.error}</p>}
      </div>
    </Dialog>
  );
}
