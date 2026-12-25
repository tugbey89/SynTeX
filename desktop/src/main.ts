// SynTeX desktop app: starts the Fastify server in this process and opens the interface
// in an Electron window. The server is reachable only from 127.0.0.1.
import { BrowserWindow, Menu, app, dialog, ipcMain, screen, shell, type MenuItemConstructorOptions } from 'electron';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { canSelfUpdate, downloadUpdate, installAndRestart, updateReady } from './updater.js';

const HERE = import.meta.dirname; // desktop/dist (development) or app.asar/dist (packaged)
const REPO_ROOT = join(HERE, '..', '..'); // only meaningful when not packaged

/**
* A fixed port is preferred: the interface keeps its settings (last project, split ratio…) in
* localStorage, which is tied to the address (port included). If the port is taken, a random one is used.
 */
const PREFERRED_PORT = 41731;

let serverUrl = '';
let backend: { flushDrive(timeoutMs?: number): Promise<void>; stopServer(): Promise<void> } | null = null;
let mainWindow: BrowserWindow | null = null;
const IS_MAC = process.platform === 'darwin';

// Windows groups taskbar buttons and pinned shortcuts by this id; it must match the installer's appId.
if (process.platform === 'win32') app.setAppUserModelId('app.syntex.desktop');

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
  app.whenReady().then(main);
}

app.on('window-all-closed', () => app.quit());

// Quitting: the interface saves what's typed, then the server flushes Drive and stops cleanly
// (closing compiles, terminals, sync engines and the HTTP socket).
let readyToQuit = false;
let quitting = false;
app.on('before-quit', (e) => {
  if (readyToQuit || !backend) return;
  e.preventDefault();
  if (quitting) return;
  quitting = true;
  void (async () => {
    await saveOpenEdits();
    await withTimeout(backend!.stopServer(), 12_000).catch(() => {});
    readyToQuit = true;
    app.quit();
  })();
});

// Enforce navigation & popup guards on ALL windows (including child windows opened via window.open).
app.on('web-contents-created', (_ev, contents) => {
  contents.setWindowOpenHandler(({ url }) => {
    if (isLocal(url)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          autoHideMenuBar: true,
          width: 1000,
          height: 1100,
          webPreferences: {
            preload: undefined,
            contextIsolation: true,
            sandbox: true,
            nodeIntegration: false,
          },
        },
      };
    }
    openExternal(url);
    return { action: 'deny' };
  });
  contents.on('will-navigate', (e, url) => {
    if (isLocal(url)) return;
    e.preventDefault();
    openExternal(url);
  });
});

const withTimeout = <T>(p: Promise<T>, ms: number) =>
  Promise.race([p, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), ms))]);

/** Asks the interface to save its unsaved typing (it's linked projects' autosave, done now). */
async function saveOpenEdits() {
  const win = mainWindow;
  if (!win || win.isDestroyed()) return;
  await withTimeout(win.webContents.executeJavaScript('window.syntexBeforeClose ? window.syntexBeforeClose() : null', true), 5000).catch(() => {});
}

// --- Environment ----------------------------------------------------------

/**
 * Apps opened from the Finder or the Dock get only the system PATH (/usr/bin:/bin:…), so programs
 * installed with Homebrew or in the user's own folders (tectonic, git, npm, claude) aren't found.
 * Takes the PATH from the user's login shell, as their own terminal has it, and adds the usual
 * Homebrew folders in case the shell can't be asked.
 */
function fixMacPath() {
  if (!IS_MAC) return;
  const parts = (process.env.PATH ?? '').split(delimiter).filter(Boolean);
  try {
    const sh = process.env.SHELL || '/bin/zsh';
    const isFish = /(?:^|\/)fish$/i.test(sh);
    const cmd = isFish
      ? 'printf "__SYNTEX_PATH__%s__SYNTEX_PATH__" (string join : $PATH)'
      : 'printf "__SYNTEX_PATH__%s__SYNTEX_PATH__" "$PATH"';
    const out = execFileSync(sh, ['-l', '-c', cmd], {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const m = /__SYNTEX_PATH__([\s\S]*?)__SYNTEX_PATH__/.exec(out);
    if (m) parts.unshift(...m[1].trim().split(delimiter).filter(Boolean));
  } catch {
    /* a broken or slow shell profile: fall back to the usual folders */
  }
  parts.push('/opt/homebrew/bin', '/usr/local/bin', join(homedir(), '.local', 'bin'), join(homedir(), '.cargo', 'bin'));
  process.env.PATH = [...new Set(parts)].join(delimiter);
}

function configureEnvironment(): string {
  fixMacPath();
  const projects = process.env.SYNTEX_PROJECTS ?? join(app.getPath('documents'), 'SynTeX');
  if (!existsSync(projects)) {
    mkdirSync(projects, { recursive: true });
    importRepoProjects(projects);
  }
  process.env.SYNTEX_PROJECTS = projects;
  // For checking for updates (server/src/update.ts)
  process.env.SYNTEX_APP_VERSION = app.getVersion();
  if (app.isPackaged) process.env.SYNTEX_PACKAGED = '1';

  const resources = app.isPackaged ? process.resourcesPath : null;
  process.env.SYNTEX_WEB_DIST ??= resources ? join(resources, 'web') : join(REPO_ROOT, 'web', 'dist');
  process.env.SYNTEX_TEMPLATES ??= resources ? join(resources, 'templates') : join(REPO_ROOT, 'server', 'templates');

  const exe = process.platform === 'win32' ? 'tectonic.exe' : 'tectonic';
  const bundled = resources ? join(resources, 'bin', exe) : join(REPO_ROOT, 'bin', exe);
  if (!process.env.TECTONIC && existsSync(bundled)) process.env.TECTONIC = bundled;

  return projects;
}

/**
* On first launch, the development build copies the repository's projects/ folder to the new place
* (it doesn't move it: the repository copy stays as is). Build output and trash are skipped.
 */
function importRepoProjects(target: string) {
  if (app.isPackaged) return;
  const legacy = join(REPO_ROOT, 'projects');
  if (!existsSync(legacy)) return;
  cpSync(legacy, target, {
    recursive: true,
    filter: (src) => {
      const rel = src.slice(legacy.length);
      return !rel.startsWith(`${sep}.trash`) && !rel.includes(`${sep}.syntex${sep}build`) && !rel.includes(`${sep}.syntex${sep}trash`);
    },
  });
}

async function startBackend(): Promise<string> {
  // Environment variables must be set before the server module loads (paths.ts reads them on import).
  const server = (await import(pathToFileURL(join(HERE, 'server.mjs')).href)) as {
    startServer(o: { port?: number; host?: string }): Promise<string>;
    flushDrive(timeoutMs?: number): Promise<void>;
    stopServer(): Promise<void>;
    setReleaseInstaller(i: { download(): Promise<string> } | null): void;
  };
  backend = server;
  // "Update and restart" in the installed app downloads the release with electron-updater.
  if (canSelfUpdate()) server.setReleaseInstaller({ download: downloadUpdate });
  try {
    return await server.startServer({ port: PREFERRED_PORT });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw err;
    return server.startServer({ port: 0 });
  }
}

// --- Window ---------------------------------------------------------------

interface Bounds {
  x?: number;
  y?: number;
  width: number;
  height: number;
  maximized?: boolean;
}

const boundsFile = () => join(app.getPath('userData'), 'window.json');

function loadBounds(): Bounds {
  try {
    const b = JSON.parse(readFileSync(boundsFile(), 'utf8')) as Bounds;
    if (!(b.width > 0 && b.height > 0)) throw new Error('no size');
    // On a screen that's no longer connected the window would open out of sight: enough of its title
    // bar must be on one, or it opens in the middle.
    const { x, y } = b;
    const visible =
      typeof x === 'number' &&
      typeof y === 'number' &&
      screen.getAllDisplays().some(({ workArea: a }) => Math.min(x + b.width, a.x + a.width) - Math.max(x, a.x) >= 120 && y >= a.y - 20 && y < a.y + a.height - 40);
    return visible ? b : { width: b.width, height: b.height, maximized: b.maximized };
  } catch {
    return { width: 1440, height: 900 };
  }
}

function saveBounds(win: BrowserWindow) {
  try {
    const b = win.getNormalBounds();
    writeFileSync(boundsFile(), JSON.stringify({ ...b, maximized: win.isMaximized() }));
  } catch {
    /* not saving the window position is harmless */
  }
}

const isLocal = (url: string) => url === serverUrl || url.startsWith(serverUrl + '/');

function openExternal(url: string) {
  if (/^(https?|mailto):/i.test(url)) void shell.openExternal(url);
}

function createWindow() {
  const b = loadBounds();
  const win = new BrowserWindow({
    ...b,
    minWidth: 900,
    minHeight: 600,
    title: 'SynTeX',
    // In the packaged app electron-builder provides the icon.
    icon: app.isPackaged ? undefined : join(HERE, '..', 'build', 'icon.png'),
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(HERE, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      // Off until it's turned on in the editor (see syntex:spelling)
      spellcheck: true,
    },
  });
  mainWindow = win;
  win.webContents.session.setSpellCheckerEnabled(false);
  if (b.maximized) win.maximize();
  win.once('ready-to-show', () => win.show());
  // Closing the window saves what's typed first (see before-quit), so it doesn't ask.
  let saved = false;
  let saving = false;
  win.on('close', (e) => {
    saveBounds(win);
    if (saved) return;
    e.preventDefault();
    if (saving) return;
    saving = true;
    void saveOpenEdits().finally(() => {
      saving = false;
      saved = true;
      if (!win.isDestroyed()) win.close();
    });
  });
  win.on('closed', () => (mainWindow = null));

  // With unsaved changes the interface blocks unloading via beforeunload; in Electron
  // it's up to us to ask the user (otherwise the window silently refuses to close).
  win.webContents.on('will-prevent-unload', (e) => {
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning',
      buttons: ['Quit without saving', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      title: 'SynTeX',
      message: 'You have unsaved changes',
      detail: 'If you continue, changes since your last save will be lost.',
    });
    if (choice === 0) {
      e.preventDefault();
    } else {
      // User cancelled close/quit: re-arm save and quit handlers for the next close attempt.
      saved = false;
      readyToQuit = false;
      quitting = false;
    }
  });

  void win.loadURL(serverUrl);
}

function buildMenu(projectsDir: string) {
  const checkUpdates: MenuItemConstructorOptions = {
    label: 'Check for Updates…',
    click: () => mainWindow?.webContents.send('syntex:check-updates'),
  };
  const about = () =>
    void dialog.showMessageBox({
      title: 'SynTeX',
      message: `SynTeX ${app.getVersion()}`,
      detail: `AI-assisted LaTeX editor that runs locally.\n\nProjects: ${projectsDir}`,
    });
  const template: MenuItemConstructorOptions[] = [
    // On macOS the first menu is the app menu, named after the app (About, Hide, Quit…).
    ...(IS_MAC
      ? [
          {
            label: app.name,
            submenu: [
              { label: 'About SynTeX', click: about },
              checkUpdates,
              { type: 'separator' },
              { role: 'services' },
              { type: 'separator' },
              { role: 'hide' },
              { role: 'hideOthers' },
              { role: 'unhide' },
              { type: 'separator' },
              { role: 'quit' },
            ],
          } as MenuItemConstructorOptions,
        ]
      : []),
    {
      label: 'File',
      submenu: [
        {
          label: 'Open Folder…',
          accelerator: 'CmdOrCtrl+O',
          click: () => mainWindow?.webContents.send('syntex:open-folder'),
        },
        { label: IS_MAC ? 'Show Projects Folder in Finder' : 'Show Projects Folder', click: () => void shell.openPath(projectsDir) },
        { type: 'separator' },
        IS_MAC ? { role: 'close' } : { role: 'quit', label: 'Quit' },
      ],
    },
    // On macOS copy/paste shortcuts don't work without a menu.
    ...(IS_MAC ? [{ role: 'editMenu' } as MenuItemConstructorOptions] : []),
    {
      label: 'View',
      submenu: [
        { role: 'reload', label: 'Reload' },
        { role: 'toggleDevTools', label: 'Developer Tools' },
        { type: 'separator' },
        { role: 'resetZoom', label: 'Actual Size' },
        { role: 'zoomIn', label: 'Zoom In' },
        { role: 'zoomOut', label: 'Zoom Out' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: 'Full Screen' },
      ],
    },
    ...(IS_MAC ? [{ role: 'windowMenu' } as MenuItemConstructorOptions] : []),
    {
      label: 'Help',
      submenu: IS_MAC ? [checkUpdates] : [checkUpdates, { type: 'separator' }, { label: 'About SynTeX', click: about }],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// Folder picker; only answers requests from the SynTeX interface.
ipcMain.handle('syntex:pick-folder', async (e) => {
  if (!isLocal(e.senderFrame?.url ?? '')) return null;
  const win = BrowserWindow.fromWebContents(e.sender);
  const opts = {
    title: 'Choose a folder to open as a project',
    buttonLabel: 'Open',
    properties: ['openDirectory', 'createDirectory'] as ('openDirectory' | 'createDirectory')[],
  };
  const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
  return r.canceled ? null : (r.filePaths[0] ?? null);
});

// Opens a project folder in the file manager. Rejects UNC/network paths and macOS executable bundles.
const MAC_BUNDLE_RE = /\.(app|pkg|mpkg|prefpane|bundle|action|workflow|command|inetloc)\/?$/i;
ipcMain.handle('syntex:show-folder', async (e, path: unknown) => {
  if (!isLocal(e.senderFrame?.url ?? '') || typeof path !== 'string' || !isAbsolute(path)) return false;
  if (/^(\\\\|\/\/)/.test(path)) return false; // block Windows UNC / SMB network paths
  if (IS_MAC && MAC_BUNDLE_RE.test(path)) return false; // macOS bundles are directories that openPath would execute
  try {
    if (!statSync(path).isDirectory()) return false;
  } catch {
    return false;
  }
  return (await shell.openPath(path)) === '';
});

// Opens one of SynTeX's own pages in the system browser (choosing from Google Drive needs the
// browser's Google sign-in).
ipcMain.handle('syntex:open-in-browser', (e, url: unknown) => {
  if (!isLocal(e.senderFrame?.url ?? '') || typeof url !== 'string' || !isLocal(url)) return false;
  void shell.openExternal(url);
  return true;
});

// Spell checking of what's typed, with Chromium's own checker. Except on macOS, which has its own
// dictionaries, the ones chosen are downloaded once (from Google's servers, as in Chrome).
ipcMain.handle('syntex:spelling', (e, on: unknown, languages: unknown) => {
  if (!isLocal(e.senderFrame?.url ?? '')) return [];
  const { session } = e.sender;
  session.setSpellCheckerEnabled(on === true);
  const wanted = Array.isArray(languages) ? languages.filter((l): l is string => typeof l === 'string') : [];
  if (IS_MAC || on !== true) return wanted;
  const known = wanted.filter((l) => session.availableSpellCheckerLanguages.includes(l));
  session.setSpellCheckerLanguages(known);
  return known;
});

ipcMain.handle('syntex:spelling-words', (e) => (isLocal(e.senderFrame?.url ?? '') ? e.sender.session.listWordsInSpellCheckerDictionary() : []));

ipcMain.handle('syntex:spelling-add', (e, word: unknown) => {
  if (!isLocal(e.senderFrame?.url ?? '') || typeof word !== 'string' || !word || word.length > 100) return;
  e.sender.session.addWordToSpellCheckerDictionary(word);
});

// Restarts after an update; only the SynTeX interface may ask. A downloaded release is installed
// on the way: what's typed and what Google Drive doesn't have yet go out first, because the
// installer closes SynTeX without waiting for before-quit.
ipcMain.handle('syntex:restart', async (e) => {
  if (!isLocal(e.senderFrame?.url ?? '')) return;
  await saveOpenEdits();
  if (backend) await withTimeout(backend.stopServer(), 12_000).catch(() => {});
  readyToQuit = true;
  if (updateReady()) {
    installAndRestart();
    return;
  }
  app.relaunch();
  app.quit();
});

async function main() {
  try {
    const projectsDir = configureEnvironment();
    serverUrl = await startBackend();
    // The development build has no app bundle icon; the packaged app's comes from electron-builder.
    if (IS_MAC && !app.isPackaged) app.dock?.setIcon(join(HERE, '..', 'build', 'icon.png'));
    buildMenu(projectsDir);
    createWindow();
  } catch (err) {
    dialog.showErrorBox('SynTeX couldn\'t start', err instanceof Error ? (err.stack ?? err.message) : String(err));
    app.quit();
  }
}
