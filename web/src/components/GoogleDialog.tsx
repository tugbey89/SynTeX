import { useEffect, useRef, useState } from 'react';
import { api, type BackupStatus, type DriveFolder, type DriveProject, type GoogleStatus, type SyncStatus } from '../api';
import { parseGoogleClient } from '../../../shared/googleClient';
import { desktop } from '../desktop';
import { Dialog, useAsyncAction } from './Dialog';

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
  /** SynTeX projects in Drive (this account's and shared with it); null while loading */
  const [remote, setRemote] = useState<DriveProject[] | null>(null);
  const [downloading, setDownloading] = useState<string | null>(null);
  const [browsing, setBrowsing] = useState(false);
  const act = useAsyncAction();

  const refreshRemote = () =>
    api
      .driveProjects()
      .then(setRemote)
      .catch(() => setRemote([]));

  useEffect(() => {
    let live = true;
    api
      .googleStatus()
      .then((s) => {
        if (!live) return;
        setG(s);
        if (s.connected && s.driveAccess) void refreshRemote();
      })
      .catch((e) => live && act.setError((e as Error).message));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // While the sign-in page is open in the browser, check every 2 seconds whether it's done.
  useEffect(() => {
    if (!waiting) return;
    let live = true;
    let checking = false;
    const id = window.setInterval(async () => {
      if (checking) return;
      checking = true;
      try {
        const s = await api.googleStatus().catch(() => null);
        if (live && s?.connected && s.driveAccess) {
          setG(s);
          setWaiting(false);
          void refreshRemote();
        }
      } finally {
        checking = false;
      }
    }, 2000);
    return () => {
      live = false;
      window.clearInterval(id);
    };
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

  /** Downloads a project from Drive (into the chosen empty folder, if any) and opens it. */
  const join = (folder: string, name?: string) =>
    act.run(async () => {
      setDownloading(name ?? folder);
      try {
        const r = await api.joinFromDrive(folder, target ?? undefined);
        onChanged(r.name);
        onClose();
      } finally {
        setDownloading(null);
      }
    });

  /** A folder chosen in the Drive browser: the project here if it's linked already, else downloaded. */
  const openFolder = (f: { id: string; name: string; local?: string | null }) => {
    if (f.local) {
      onChanged(f.local);
      onClose();
    } else join(f.id, f.name);
  };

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
              <button className="danger-text" disabled={act.busy} onClick={disconnect} title="Signs out this computer only; your other computers stay connected">
                Disconnect
              </button>
            </div>
          ) : null}
          {g.connected && !g.driveAccess && (
            <div className="warn-box">
              <p>
                SynTeX needs access to your Google Drive to see the files co-authors add to a shared project, and Google
                didn't give it (or this connection was made by an earlier SynTeX, which asked for less). Connect again and,
                on Google's page, tick <b>See, edit, create and delete all of your Google Drive files</b>.
              </p>
              <div className="key-row">
                <button className="primary" disabled={act.busy || waiting} onClick={connect}>
                  {waiting ? 'Waiting for Google sign-in in your browser…' : 'Connect again'}
                </button>
                {waiting && <button onClick={() => setWaiting(false)}>Cancel</button>}
              </div>
            </div>
          )}
          {!g.connected && (
            <>
              <p className="hint">
                Sign-in opens in your web browser. SynTeX asks for access to your Drive so that it sees every file in a shared
                project folder, also the ones co-authors add; it only opens SynTeX project folders. If Google says it hasn't
                verified the app, choose <i>Advanced → Go to SynTeX</i> (or the name your Google client was given). The
                connection stays on this computer.
              </p>
              <div className="warn-box">
                <p>
                  On Google's last page, tick <b>See, edit, create and delete all of your Google Drive files</b> before you
                  press <i>Continue</i>: Google leaves it unticked, and without it SynTeX can't connect.
                </p>
              </div>
              <div className="key-row">
                <button className="primary" disabled={act.busy || waiting} onClick={connect}>
                  {waiting ? 'Waiting for Google sign-in in your browser…' : 'Connect Google account'}
                </button>
                {waiting && <button onClick={() => setWaiting(false)}>Cancel</button>}
              </div>
            </>
          )}
        </section>
      )}

      {g?.connected && g.driveAccess && (
        <AllProjects
          remote={remote?.filter((r) => !r.sharedBy) ?? null}
          refreshRemote={refreshRemote}
          download={async (folderId) => (await api.joinFromDrive(folderId)).name}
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
                Synced with{' '}
                <a href={url} target="_blank" rel="noreferrer">
                  the project's Drive folder
                </a>
                , where every file is an ordinary file (.tex files stay plain text). Changes go both ways within a few
                seconds; files added here or in the Drive folder appear on the other side. Compiling fetches everyone's
                latest text first.
              </p>
              {shared && <ShareHelp url={url} />}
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
                Creates a <b>SynTeX – {project}</b> folder in your Drive and copies the project there, every file as it is.
                From then on SynTeX saves as you type and keeps both sides in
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
          <h4 className="settings-h">Open from Google Drive</h4>
          <p className="hint">
            Any Drive folder can be a project: its files appear in the file list, and SynTeX keeps them in sync while you edit
            and compile on this computer. Below: SynTeX projects someone shared with you.
          </p>
          {remote === null && <p className="muted">Looking in Google Drive…</p>}
          {remote?.filter((r) => r.sharedBy && !r.local).map((r) => (
            <div key={r.folderId} className="key-row">
              <span className="grow">
                {r.name} <span className="muted">· shared by {r.sharedBy}</span>
              </span>
              <button disabled={act.busy} onClick={() => join(r.folderId, r.name)}>
                {downloading === r.name ? 'Downloading…' : 'Download and open'}
              </button>
            </div>
          ))}
          {remote && !remote.some((r) => r.sharedBy && !r.local) && <p className="muted">None that isn't on this computer already.</p>}
          <div className="key-row">
            <button className={browsing ? '' : 'primary'} onClick={() => setBrowsing((b) => !b)}>
              {browsing ? 'Hide Google Drive' : 'Choose a folder in Google Drive…'}
            </button>
            <span className="muted">or</span>
            <input className="grow" value={joinLink} placeholder="paste a folder's Drive link" onChange={(e) => setJoinLink(e.target.value)} />
            <button disabled={act.busy || !joinLink.trim()} onClick={() => join(joinLink.trim())}>
              {downloading === joinLink.trim() ? 'Downloading…' : 'Open'}
            </button>
          </div>
          {browsing && <DriveBrowser busy={act.busy} downloading={downloading} onOpen={openFolder} />}
          {desktop && (
            <div className="key-row">
              <span className="grow muted">{target ? `Into: ${target}` : 'Into a new folder in the projects folder'}</span>
              <button onClick={chooseTarget}>Choose an empty folder…</button>
              {target && <button onClick={() => setTarget(null)}>Use the projects folder</button>}
            </div>
          )}
        </section>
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
 * Browsing Google Drive's folders (My Drive, Shared with me, and inside them) to open one as a
 * project. SynTeX lists them itself; with access to the whole Drive no Google chooser is needed.
 */
function DriveBrowser({
  busy,
  downloading,
  onOpen,
}: {
  busy: boolean;
  downloading: string | null;
  onOpen: (f: { id: string; name: string; local?: string | null }) => void;
}) {
  const [trail, setTrail] = useState<{ id: string; name: string; local?: string | null }[]>([{ id: 'root', name: 'My Drive' }]);
  const [folders, setFolders] = useState<DriveFolder[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const here = trail[trail.length - 1];
  const inFolder = trail.length > 1;

  useEffect(() => {
    let live = true;
    setFolders(null);
    setError(null);
    api
      .driveFolders(here.id)
      .then((f) => live && setFolders(f))
      .catch((e) => live && setError((e as Error).message));
    return () => {
      live = false;
    };
  }, [here.id]);

  const top = (id: string, name: string) => (
    <button className={`tab${trail[0].id === id ? ' on' : ''}`} onClick={() => setTrail([{ id, name }])}>
      {name}
    </button>
  );

  return (
    <div className="drive-browser">
      <div className="drive-tabs">
        {top('root', 'My Drive')}
        {top('shared', 'Shared with me')}
      </div>
      <div className="drive-crumbs">
        {trail.map((t, i) => (
          <span key={t.id}>
            {i > 0 && <span className="muted"> › </span>}
            {i < trail.length - 1 ? (
              <button className="link" onClick={() => setTrail(trail.slice(0, i + 1))}>
                {t.name}
              </button>
            ) : (
              <b>{t.name}</b>
            )}
          </span>
        ))}
        {inFolder && (
          <button className="primary" disabled={busy} onClick={() => onOpen(here)}>
            {downloading === here.name ? 'Downloading…' : 'Open this folder'}
          </button>
        )}
      </div>
      <div className="drive-list">
        {error && <p className="form-error">{error}</p>}
        {!error && folders === null && <p className="muted">Loading…</p>}
        {folders?.length === 0 && <p className="muted">{inFolder ? 'No subfolders here.' : 'No folders here.'}</p>}
        {folders?.map((f) => (
          <div key={f.id} className="drive-row">
            <button className="drive-folder" onClick={() => setTrail([...trail, { id: f.id, name: f.name, local: f.local }])} title="Show the folders inside">
              📁 {f.name}
            </button>
            {f.project && <span className="badge">SynTeX</span>}
            {f.sharedBy && <span className="muted">{f.sharedBy}</span>}
            <button disabled={busy} onClick={() => onOpen(f)} title={f.local ? `Already here as “${f.local}”` : 'Download it and keep it in sync'}>
              {downloading === f.name ? 'Downloading…' : f.local ? 'Open' : 'Open as project'}
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * "Keep all my projects in Google Drive", and the projects in Drive that aren't on this computer
 * (downloading them is how another computer gets them).
 */
function AllProjects({
  remote,
  refreshRemote,
  download,
  onOpen,
  onChanged,
}: {
  /** This account's own SynTeX projects in Drive; null while loading */
  remote: DriveProject[] | null;
  refreshRemote: () => Promise<void>;
  /** Downloads a Drive project; returns its name */
  download: (folderId: string) => Promise<string>;
  onOpen: (name: string) => void;
  onChanged: () => void;
}) {
  const [b, setB] = useState<BackupStatus | null>(null);
  const [downloading, setDownloading] = useState<string | null>(null);
  const act = useAsyncAction();
  const wasRunning = useRef(false);
  const changed = useRef(onChanged);
  changed.current = onChanged;

  useEffect(() => {
    api.backupStatus().then(setB).catch((e) => act.setError((e as Error).message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // While uploading, show which project; when it's done, the open project may be linked now.
  const running = !!b?.running;
  useEffect(() => {
    if (!running) {
      if (wasRunning.current) {
        wasRunning.current = false;
        changed.current();
      }
      return;
    }
    wasRunning.current = true;
    let live = true;
    let timer = 0;
    const poll = () => {
      timer = window.setTimeout(() => {
        api
          .backupStatus()
          .then((next) => {
            if (!live) return;
            setB(next);
            if (next.running) poll();
          })
          .catch(() => {
            if (live) poll();
          });
      }, 1500);
    };
    poll();
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [running]);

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
        . SynTeX doesn't invite anyone itself. In their SynTeX the project then appears under <b>☁ Drive → Shared with
        you</b>; they can also paste the folder's link there.
      </p>
    </div>
  );
}

/**
 * The Google client (OAuth client ID and secret) of the user or their research group: published
 * installers have none built in. Read from the file Google Cloud downloads, or typed in.
 */
function ClientSettings({ status, onSaved, onCancel }: { status: GoogleStatus; onSaved: () => void; onCancel?: () => void }) {
  const [clientId, setClientId] = useState(status.clientSource === 'file' ? (status.clientId ?? '') : '');
  const [clientSecret, setClientSecret] = useState('');
  const file = useRef<HTMLInputElement>(null);
  const act = useAsyncAction();
  const editing = status.clientSource === 'file';
  const save = () =>
    act.run(async () => {
      await api.googleSaveClient({ clientId, clientSecret });
      onSaved();
    });
  const saveFile = (f: File) =>
    act.run(async () => {
      await api.googleSaveClient(parseGoogleClient(await f.text()));
      onSaved();
    });
  return (
    <section>
      <h4 className="settings-h">Google client settings</h4>
      <p className="hint">
        SynTeX reaches Google Drive through a free Google Cloud project of your own. <b>One person per research group</b> sets
        it up (the steps are below); everyone else only needs that person's file. The settings are saved on this computer,
        readable only by you.
      </p>
      <div className="key-row">
        <button className="primary" disabled={act.busy} onClick={() => file.current?.click()}>
          Choose the client file (.json)…
        </button>
        <span className="muted">from your group, or from step 5 below</span>
        <input
          ref={file}
          type="file"
          accept=".json,application/json"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = ''; // so the same file can be chosen again
            if (f) saveFile(f);
          }}
        />
      </div>
      {act.error && <p className="form-error">{act.error}</p>}
      <details className="client-more" open={!editing}>
        <summary>Set up a Google client</summary>
        <ol>
          <li>
            <CloudLink path="projectcreate">Create a project</CloudLink> in Google Cloud, with any name, and keep it selected at the
            top of the page in the next steps.
          </li>
          <li>
            <CloudLink path="apis/library/drive.googleapis.com">Google Drive API</CloudLink>: press <b>Enable</b>.
          </li>
          <li>
            <CloudLink path="auth/overview">Google Auth Platform</CloudLink>: press <b>Get started</b>. Enter an app name (e.g. SynTeX)
            and your e-mail, and choose <b>External</b> (or <b>Internal</b>, if everyone is in your Google Workspace organization).
            Then under <CloudLink path="auth/scopes">Data access</CloudLink>, add the scope <code>.../auth/drive</code> and save.
          </li>
          <li>
            <CloudLink path="auth/audience">Audience</CloudLink>: press <b>Publish app</b> (not needed for Internal). Otherwise only
            the test users you list can connect, and Google signs them out every 7 days.
          </li>
          <li>
            <CloudLink path="auth/clients/create">Create a client</CloudLink> of type <b>Desktop app</b> and press <b>Download JSON</b>{' '}
            right away: Google shows the secret only then.
          </li>
          <li>Choose that file above. Then send it to your co-authors privately, and they choose it too.</li>
        </ol>
        <p className="hint">
          Google lets up to 100 people connect through a project it hasn't verified. Co-authors with different clients can work
          on the same Drive folder.
        </p>
      </details>
      <details className="client-more" open={editing}>
        <summary>Enter the client ID and secret by hand</summary>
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
        <div className="key-row">
          <span className="grow" />
          <button disabled={act.busy || !clientId.trim() || (!editing && !clientSecret.trim())} onClick={save}>
            Save
          </button>
        </div>
      </details>
      {status.configured && <p className="hint">Changing the client disconnects the Google account; connect again afterwards.</p>}
      {onCancel && (
        <div className="key-row">
          <span className="grow" />
          <button onClick={onCancel}>Cancel</button>
        </div>
      )}
    </section>
  );
}

/** A page of the Google Cloud console, in the browser */
function CloudLink({ path, children }: { path: string; children: string }) {
  return (
    <a href={`https://console.cloud.google.com/${path}`} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
}
