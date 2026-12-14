import { useEffect, useRef, useState } from 'react';
import { api, type BackupStatus, type DriveProject, type GoogleStatus, type SyncStatus } from '../api';
import { desktop } from '../desktop';
import { pickFromDrive, picksInBrowser } from '../lib/picker';
import { Dialog, useAsyncAction } from './Dialog';
import { keys } from '../lib/platform';

interface Props {
  project: string | null;
  sync: SyncStatus | null;
  /** Called after sharing, unlinking or joining, with the project to open (if any) */
  onChanged: (openProject?: string) => void;
  onClose: () => void;
}

/**
 * Google Drive: connecting the account, sharing the open project, opening a shared project and
 * stopping sync. SynTeX never invites anyone or changes sharing settings; the user shares the
 * folder in Drive.
 */
export function GoogleDialog({ project, sync: initialSync, onChanged, onClose }: Props) {
  const [g, setG] = useState<GoogleStatus | null>(null);
  const [sync, setSync] = useState<SyncStatus | null>(initialSync);
  const [waiting, setWaiting] = useState(false);
  const [shared, setShared] = useState<string | null>(null);
  const [joinLink, setJoinLink] = useState('');
  const [target, setTarget] = useState<string | null>(null);
  const [confirmUnlink, setConfirmUnlink] = useState(false);
  const [editClient, setEditClient] = useState(false);
  /** Desktop app: waiting for the choice in the system browser (what to tell the user meanwhile) */
  const [picking, setPicking] = useState<string | null>(null);
  const pickAbort = useRef<AbortController | null>(null);
  const act = useAsyncAction();

  // Stop waiting for the browser when the dialog closes.
  useEffect(() => () => pickAbort.current?.abort(), []);

  const pick = async (kind: 'folder' | 'files', parent?: string) => {
    pickAbort.current?.abort();
    const ctl = new AbortController();
    pickAbort.current = ctl;
    if (picksInBrowser) {
      setPicking(
        kind === 'folder'
          ? 'Choose the shared folder in the browser tab SynTeX opened, then come back here.'
          : keys('Google only lets SynTeX open files you choose. In the browser tab SynTeX opened, select everything (Ctrl+A) and press Select.'),
      );
    }
    try {
      return await pickFromDrive(kind, parent, ctl.signal);
    } finally {
      if (pickAbort.current === ctl) pickAbort.current = null;
      setPicking(null);
    }
  };

  useEffect(() => {
    api.googleStatus().then(setG).catch((e) => act.setError((e as Error).message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // While the sign-in page is open in the browser, check every 2 seconds whether it's done.
  useEffect(() => {
    if (!waiting) return;
    const id = window.setInterval(async () => {
      const s = await api.googleStatus().catch(() => null);
      if (s?.connected && s.driveAccess) {
        setG(s);
        setWaiting(false);
      }
    }, 2000);
    return () => window.clearInterval(id);
  }, [waiting]);

  const connect = () =>
    act.run(async () => {
      const { url } = await api.googleConnect();
      // In the desktop app this opens the system browser (Google doesn't allow sign-in inside apps).
      window.open(url, '_blank', 'noopener');
      setWaiting(true);
    });

  const disconnect = () =>
    act.run(async () => {
      await api.googleDisconnect();
      setG(await api.googleStatus());
    });

  const share = () =>
    act.run(async () => {
      if (!project) return;
      const r = await api.shareToDrive(project);
      setShared(r.folderUrl);
      setSync(await api.syncStatus(project));
      onChanged();
    });

  const doJoin = async (folder: string) => {
    const { name } = await api.joinFromDrive(folder, target ?? undefined);
    await chooseMissing(name);
    onChanged(name);
    onClose();
  };

  /**
   * Choosing a folder in Google's Picker gives SynTeX the folder but not the files in it, so ask
   * for them, one folder at a time (subfolders' files need choosing inside each subfolder).
   */
  const chooseMissing = async (name: string) => {
    for (let round = 0; round < 10; round++) {
      const s = await api.syncNow(name);
      if (!s.cantSeeFiles && !s.needsAccess?.length) return;
      const picked = await pick('files', s.needsAccessIn ?? undefined);
      if (!picked.length) return; // cancelled: the project opens, and this dialog offers it again
    }
  };
  const join = (folder: string) => act.run(() => doJoin(folder));

  const pickAndJoin = () =>
    act.run(async () => {
      const [folder] = await pick('folder');
      if (folder) await doJoin(folder.id);
    });

  const grantAccess = () =>
    act.run(async () => {
      if (!project || !sync?.folderUrl) return;
      const folderId = sync.needsAccessIn ?? sync.folderUrl.split('/').pop()!;
      const picked = await pick('files', folderId);
      if (picked.length) setSync(await api.syncNow(project));
    });

  const unlink = () =>
    act.run(async () => {
      if (!project) return;
      await api.unlinkDrive(project);
      setConfirmUnlink(false);
      setShared(null);
      setSync({ linked: false });
      onChanged();
    });

  const chooseTarget = async () => {
    if (!desktop) return;
    const path = await desktop.pickFolder();
    if (path) setTarget(path);
  };

  const linked = !!sync?.linked;
  const url = shared ?? sync?.folderUrl ?? null;

  return (
    <Dialog title="Google Drive" onClose={onClose} wide footer={<button onClick={onClose}>Close</button>}>
      <div className="drive-dialog">
      {!g && !act.error && <p className="muted">Checking the Google connection…</p>}

      {g && (!g.configured || editClient) && (
        <ClientSettings
          status={g}
          onSaved={async () => {
            setEditClient(false);
            setG(await api.googleStatus());
          }}
          onCancel={g.configured ? () => setEditClient(false) : undefined}
        />
      )}

      {g?.configured && (
        <section>
          <h4 className="settings-h">Google account</h4>
          {g.connected ? (
            <div className="key-row">
              <span className="grow">
                Connected as <b>{g.name || g.email}</b> {g.name && g.email && <span className="muted">({g.email})</span>}
              </span>
              <button className="danger-text" disabled={act.busy} onClick={disconnect}>
                Disconnect
              </button>
            </div>
          ) : null}
          {g.connected && !g.driveAccess && (
            <div className="warn-box">
              <p>
                Google didn't give SynTeX access to Drive files, so it can't share or sync. Connect again and, on Google's
                page, tick <b>See, edit, create and delete only the specific Google Drive files you use with this app</b>.
              </p>
              <button className="primary" disabled={act.busy || waiting} onClick={connect}>
                {waiting ? 'Waiting for Google sign-in in your browser…' : 'Connect again'}
              </button>
            </div>
          )}
          {!g.connected && (
            <>
              <p className="hint">
                Sign-in opens in your web browser. SynTeX can only see the files it creates and the ones you choose
                {g.fullDrive ? ' — this copy is set up to ask for your whole Drive' : ''}. The connection stays on this computer.
              </p>
              <button className="primary" disabled={act.busy || waiting} onClick={connect}>
                {waiting ? 'Waiting for Google sign-in in your browser…' : 'Connect Google account'}
              </button>
            </>
          )}
        </section>
      )}

      {g?.connected && g.driveAccess && (
        <AllProjects
          download={async (folderId) => {
            const { name } = await api.joinFromDrive(folderId);
            await chooseMissing(name);
            return name;
          }}
          onOpen={(name) => {
            onChanged(name);
            onClose();
          }}
          onChanged={async () => {
            if (project) setSync(await api.syncStatus(project).catch(() => sync));
            onChanged();
          }}
        />
      )}

      {g?.connected && g.driveAccess && project && (
        <section>
          <h4 className="settings-h">This project: {project}</h4>
          {linked && url ? (
            <>
              <p>
                Synced with Google Drive. Every text file is a Google Doc in{' '}
                <a href={url} target="_blank" rel="noreferrer">
                  the project's Drive folder
                </a>
                ; changes go both ways within a few seconds, and compiling fetches everyone's latest text first.
              </p>
              {shared && <ShareHelp url={url} />}
              {sync?.cantSeeFiles && (
                <div className="warn-box">
                  SynTeX can see this project's Drive folder but not the files in it: Google only lets SynTeX open files
                  you choose, and choosing a folder doesn't include what's inside.{' '}
                  <button className="link" disabled={act.busy || !g.pickerReady} onClick={grantAccess}>
                    Choose the files in Google Drive
                  </button>
                </div>
              )}
              {!sync?.cantSeeFiles && !!sync?.needsAccess?.length && (
                <div className="warn-box">
                  SynTeX can't open {sync.needsAccess.length === 1 ? 'one file' : `${sync.needsAccess.length} files`} of this
                  project yet: {sync.needsAccess.slice(0, 6).join(', ')}
                  {sync.needsAccess.length > 6 ? '…' : ''}. Google only lets SynTeX open files you choose.{' '}
                  <button className="link" disabled={act.busy || !g.pickerReady} onClick={grantAccess}>
                    Choose them in Google Drive
                  </button>
                </div>
              )}
              <div className="key-row">
                <button onClick={() => window.open(url, '_blank', 'noopener')}>Open in Drive</button>
                <span className="grow" />
                {confirmUnlink ? (
                  <>
                    <span className="muted">Stop syncing? The files stay on this computer and in Drive.</span>
                    <button onClick={() => setConfirmUnlink(false)}>Cancel</button>
                    <button className="danger" disabled={act.busy} onClick={unlink}>
                      Stop syncing
                    </button>
                  </>
                ) : (
                  <button className="danger-text" onClick={() => setConfirmUnlink(true)}>
                    Stop syncing…
                  </button>
                )}
              </div>
            </>
          ) : (
            <>
              <p className="hint">
                Creates a <b>SynTeX – {project}</b> folder in your Drive and copies the project there: text files (.tex, .bib…)
                become Google Docs, figures stay ordinary files. From then on SynTeX saves as you type and keeps both sides in
                sync while the project is open. Only you can see the folder until you share it in Drive; each co-author
                uses SynTeX on their own computer and compiles there.
              </p>
              <button className="primary" disabled={act.busy} onClick={share}>
                {act.busy ? 'Copying the project to Drive…' : 'Share with Google Drive'}
              </button>
            </>
          )}
        </section>
      )}

      {g?.connected && g.driveAccess && (
        <section>
          <h4 className="settings-h">Open a shared project</h4>
          <p className="hint">
            When someone shared a SynTeX project's Drive folder with you, choose it here; SynTeX downloads it and keeps it in sync.
          </p>
          {desktop && (
            <div className="key-row">
              <span className="grow muted">{target ? `Into: ${target}` : 'Into a new folder in the projects folder'}</span>
              <button onClick={chooseTarget}>Choose an empty folder…</button>
              {target && <button onClick={() => setTarget(null)}>Use the projects folder</button>}
            </div>
          )}
          <div className="key-row">
            <button className="primary" disabled={act.busy || !g.pickerReady} onClick={pickAndJoin} title={g.pickerReady ? '' : 'SYNTEX_GOOGLE_API_KEY is not set'}>
              Choose from Google Drive…
            </button>
            <span className="muted">or</span>
            <input className="grow" value={joinLink} placeholder="Paste the folder's Drive link" onChange={(e) => setJoinLink(e.target.value)} />
            <button disabled={act.busy || !joinLink.trim()} onClick={() => join(joinLink.trim())}>
              Open
            </button>
          </div>
          {!g.fullDrive && (
            <p className="hint">
              A pasted link only works for folders SynTeX already has access to; for a folder someone else shared, use
              "Choose from Google Drive".
            </p>
          )}
        </section>
      )}

      {picking && (
        <div className="picking">
          <span className="grow muted">
            {picking}
          </span>
          <button onClick={() => pickAbort.current?.abort()}>Cancel</button>
        </div>
      )}
      {act.error && <p className="form-error">{act.error}</p>}
      {g?.configured && !editClient && g.clientSource !== 'env' && (
        <p className="hint client-link">
          <button className="link" onClick={() => setEditClient(true)}>
            Google client settings…
          </button>
        </p>
      )}
      </div>
    </Dialog>
  );
}

/**
 * "Keep all my projects in Google Drive", and the projects in Drive that aren't on this computer
 * (downloading them is how another computer gets them).
 */
function AllProjects({
  download,
  onOpen,
  onChanged,
}: {
  /** Downloads a Drive project (asking for its files if Google needs that); returns its name */
  download: (folderId: string) => Promise<string>;
  onOpen: (name: string) => void;
  onChanged: () => void;
}) {
  const [b, setB] = useState<BackupStatus | null>(null);
  const [remote, setRemote] = useState<DriveProject[] | null>(null);
  const [downloading, setDownloading] = useState<string | null>(null);
  const act = useAsyncAction();
  const wasRunning = useRef(false);
  const changed = useRef(onChanged);
  changed.current = onChanged;

  const refreshRemote = () =>
    api
      .driveProjects()
      .then(setRemote)
      .catch(() => setRemote([]));

  useEffect(() => {
    api.backupStatus().then(setB).catch((e) => act.setError((e as Error).message));
    void refreshRemote();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // While uploading, show which project; when it's done, the open project may be linked now.
  useEffect(() => {
    if (!b?.running) {
      if (wasRunning.current) {
        wasRunning.current = false;
        changed.current();
      }
      return;
    }
    wasRunning.current = true;
    const id = window.setTimeout(() => api.backupStatus().then(setB).catch(() => {}), 1500);
    return () => window.clearTimeout(id);
  }, [b]);

  const toggle = (on: boolean) => act.run(async () => setB(await api.setAutoBackup(on)));
  const retry = () => act.run(async () => setB(await api.runBackup()));
  const separate = (name: string) =>
    act.run(async () => {
      await api.shareToDrive(name);
      setB(await api.backupStatus());
      onChanged();
    });
  const skip = (name: string) => act.run(async () => setB(await api.skipBackup(name)));

  const missing = remote?.filter((r) => !r.local) ?? [];
  const downloadOne = (r: DriveProject) =>
    act.run(async () => {
      setDownloading(r.name);
      try {
        onOpen(await download(r.folderId));
      } finally {
        setDownloading(null);
      }
    });
  const downloadAll = () =>
    act.run(async () => {
      try {
        for (const r of missing) {
          setDownloading(r.name);
          await download(r.folderId);
        }
      } finally {
        setDownloading(null);
        await refreshRemote();
        setB(await api.backupStatus().catch(() => b));
        onChanged();
      }
    });

  const running = !!b?.running;
  return (
    <section>
      <h4 className="settings-h">All my projects</h4>
      <label className="check">
        <input type="checkbox" checked={!!b?.auto} disabled={!b || act.busy} onChange={(e) => toggle(e.target.checked)} />
        <span>
          <b>Keep all my projects in Google Drive</b>, to open them on other computers too
        </span>
      </label>
      <p className="hint">
        Each project gets its own <b>SynTeX – name</b> folder in your Drive, which only you can see unless you share it there.
        New projects are added by themselves. Changes go to Drive a few seconds after you type, and whatever is left is sent
        when SynTeX closes: there's nothing to save or upload by hand.
      </p>
      {b?.auto && (
        <p className="muted">
          {running
            ? b.current
              ? `Copying “${b.current}” to Drive…`
              : 'Checking projects…'
            : b.notInDrive === 0
              ? 'All projects on this computer are in Drive.'
              : b.problems.length
                ? `${b.notInDrive} project${b.notInDrive === 1 ? ' isn’t' : 's aren’t'} in Drive yet:`
                : `${b.notInDrive} project${b.notInDrive === 1 ? '' : 's'} waiting to be copied to Drive.`}
        </p>
      )}
      {b?.auto && !running && b.problems.length > 0 && (
        <div className="warn-box">
          {b.problems.map((p) => (
            <div key={p.name} className="key-row">
              <span className="grow">
                <b>{p.name}</b>: {p.inDrive ? 'a project with this name is in your Drive already but isn’t linked to this copy.' : p.error}
              </span>
              {p.inDrive && (
                <>
                  <button disabled={act.busy} onClick={() => separate(p.name)} title="Makes a second Drive folder for this copy">
                    Upload as a separate copy
                  </button>
                  <button disabled={act.busy} onClick={() => skip(p.name)}>
                    Don't back up
                  </button>
                </>
              )}
            </div>
          ))}
          {b.problems.some((p) => !p.inDrive) && (
            <div className="key-row">
              <span className="grow" />
              <button disabled={act.busy} onClick={retry}>
                Try again
              </button>
            </div>
          )}
          {b.problems.some((p) => p.inDrive) && (
            <p className="hint">
              To use the Drive copy instead, move this computer's copy to the trash (☰ Projects) and download it below.
            </p>
          )}
        </div>
      )}

      {missing.length > 0 && (
        <>
          <h4 className="settings-h">In your Drive, not on this computer</h4>
          {missing.map((r) => (
            <div key={r.folderId} className="key-row">
              <span className="grow">
                {r.name}
                {r.modifiedTime && <span className="muted"> · changed {new Date(r.modifiedTime).toLocaleDateString()}</span>}
              </span>
              <button disabled={act.busy} onClick={() => downloadOne(r)}>
                {downloading === r.name ? 'Downloading…' : 'Download and open'}
              </button>
            </div>
          ))}
          {missing.length > 1 && (
            <div className="key-row">
              <span className="grow" />
              <button className="primary" disabled={act.busy} onClick={downloadAll}>
                {downloading ? `Downloading “${downloading}”…` : `Download all ${missing.length}`}
              </button>
            </div>
          )}
        </>
      )}
      {act.error && <p className="form-error">{act.error}</p>}
    </section>
  );
}

function ShareHelp({ url }: { url: string }) {
  return (
    <div className="warn-box">
      <p>
        <b>Done.</b> To work together, share the folder with your co-authors in Drive (Share → add their e-mail, as Editor):{' '}
        <a href={url} target="_blank" rel="noreferrer">
          open the folder
        </a>
        . SynTeX doesn't invite anyone itself.
      </p>
      <p>
        Tell co-authors who edit a Doc in the browser to turn off Docs' automatic substitutions first (<i>Tools → Preferences</i>:
        smart quotes, automatic dashes and other substitutions); they turn <code>"</code>, <code>--</code> and <code>...</code>{' '}
        into characters LaTeX doesn't expect. SynTeX warns when such characters arrive, but doesn't change them.
      </p>
    </div>
  );
}

/**
 * The Google Cloud project's OAuth client (Desktop app) and the Picker API key, entered once.
 * Stored on this computer in SynTeX's settings folder, readable only by you.
 */
function ClientSettings({ status, onSaved, onCancel }: { status: GoogleStatus; onSaved: () => void; onCancel?: () => void }) {
  const [clientId, setClientId] = useState(status.clientSource === 'file' ? (status.clientId ?? '') : '');
  const [clientSecret, setClientSecret] = useState('');
  const [apiKey, setApiKey] = useState('');
  const act = useAsyncAction();
  const editing = status.clientSource === 'file';
  const save = () =>
    act.run(async () => {
      await api.googleSaveClient({ clientId, clientSecret, apiKey });
      onSaved();
    });
  return (
    <section>
      <h4 className="settings-h">Google client settings</h4>
      <p className="hint">
        From your Google Cloud project (the README lists the steps): the OAuth client of type <b>Desktop app</b>, and an API
        key for the Google Picker. They're saved on this computer, readable only by you; every computer and co-author uses
        the same values.
      </p>
      <label className="field">
        <span>Client ID</span>
        <input value={clientId} placeholder="123456789-abc….apps.googleusercontent.com" onChange={(e) => setClientId(e.target.value)} />
      </label>
      <label className="field">
        <span>Client secret</span>
        <input
          type="password"
          value={clientSecret}
          placeholder={editing ? 'Leave empty to keep the saved one' : 'GOCSPX-…'}
          onChange={(e) => setClientSecret(e.target.value)}
        />
      </label>
      <label className="field">
        <span>
          API key <span className="muted">— for choosing a shared folder with the Google Picker</span>
        </span>
        <input
          type="password"
          value={apiKey}
          placeholder={editing ? 'Leave empty to keep the saved one' : 'AIza…'}
          onChange={(e) => setApiKey(e.target.value)}
        />
      </label>
      {editing && <p className="hint">Changing the client ID disconnects the Google account; connect again afterwards.</p>}
      <div className="key-row">
        <span className="grow" />
        {onCancel && <button onClick={onCancel}>Cancel</button>}
        <button className="primary" disabled={act.busy || !clientId.trim() || (!editing && !clientSecret.trim())} onClick={save}>
          Save
        </button>
      </div>
      {act.error && <p className="form-error">{act.error}</p>}
    </section>
  );
}
