// Updating the installed app with electron-updater. New versions come from the releases of the
// public SynTeX repository (the `publish` setting in electron-builder.yml, which the
// packaged app carries as resources/app-update.yml); scripts/release.mjs publishes them.
//
// The server decides when to check and shows what's new (server/src/update.ts); this only
// downloads the release when the user chooses "Update and restart", then installs it on restart.
import { app } from 'electron';
import electronUpdater from 'electron-updater';

/**
 * Where the installed app can replace itself: the Windows installer and the AppImage. The macOS
 * build is only ad-hoc signed, which Squirrel.Mac refuses, so there SynTeX links to the download.
 */
export function canSelfUpdate(): boolean {
  if (!app.isPackaged) return false;
  if (process.platform === 'win32') return true;
  if (process.platform === 'linux') return !!process.env.APPIMAGE;
  return false;
}

let ready: string | null = null;
let downloading: Promise<string> | null = null;
let initialized = false;

/** Accessed lazily: reading `autoUpdater` creates the platform's updater. */
const updater = () => {
  const u = electronUpdater.autoUpdater;
  if (!initialized) {
    initialized = true;
    u.autoDownload = false;
    // Downloaded but not restarted (the window was closed instead): installs when SynTeX quits.
    u.autoInstallOnAppQuit = true;
    // electron-updater emits 'error' on network/checksum/spawn failures; without a listener Node throws.
    u.on('error', (err) => console.error('[updater]', err));
  }
  return u;
};

/** Downloads the latest release; resolves with its version once it can be installed. */
export function downloadUpdate(): Promise<string> {
  if (ready !== null) return Promise.resolve(ready);
  downloading ??= (async () => {
    const u = updater();
    const r = await u.checkForUpdates();
    if (!r?.isUpdateAvailable) throw new Error('No newer version was found.');
    await u.downloadUpdate(r.cancellationToken);
    ready = r.updateInfo.version;
    return ready;
  })().finally(() => {
    downloading = null;
  });
  return downloading;
}

/** A downloaded version is waiting to be installed. */
export const updateReady = () => ready !== null;

/** Quits, installs the downloaded version without asking again, and starts it. */
export function installAndRestart() {
  updater().quitAndInstall(true, true);
}
