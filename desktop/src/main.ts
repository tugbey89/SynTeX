// SynTeX desktop app: starts the Fastify server in this process and opens the interface
// in an Electron window. The server is reachable only from 127.0.0.1.
import { BrowserWindow, Menu, app, dialog, ipcMain, shell, type MenuItemConstructorOptions } from 'electron';
import { cpSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const HERE = import.meta.dirname; // desktop/dist (development) or app.asar/dist (packaged)
const REPO_ROOT = join(HERE, '..', '..'); // only meaningful when not packaged

/**
* A fixed port is preferred: the interface keeps its settings (last project, split ratio…) in
* localStorage, which is tied to the address (port included). If the port is taken, a random one is used.
 */
const PREFERRED_PORT = 41731;

let serverUrl = '';
let mainWindow: BrowserWindow | null = null;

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

// --- Environment ----------------------------------------------------------

function configureEnvironment(): string {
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
  };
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
    return JSON.parse(readFileSync(boundsFile(), 'utf8')) as Bounds;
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
      spellcheck: false,
    },
  });
  mainWindow = win;
  if (b.maximized) win.maximize();
  win.once('ready-to-show', () => win.show());
  win.on('close', () => saveBounds(win));
  win.on('closed', () => (mainWindow = null));

  // Reference links (doi.org, journal guidelines) open in the system browser; the PDF opens in its own window.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isLocal(url)) {
      return { action: 'allow', overrideBrowserWindowOptions: { autoHideMenuBar: true, width: 1000, height: 1100 } };
    }
    openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (isLocal(url)) return;
    e.preventDefault();
    openExternal(url);
  });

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
    if (choice === 0) e.preventDefault();
  });

  void win.loadURL(serverUrl);
}

function buildMenu(projectsDir: string) {
  const template: MenuItemConstructorOptions[] = [
    {
      label: 'File',
      submenu: [
        {
          label: 'Open Folder…',
          accelerator: 'CmdOrCtrl+O',
          click: () => mainWindow?.webContents.send('syntex:open-folder'),
        },
        { label: 'Show Projects Folder', click: () => void shell.openPath(projectsDir) },
        { type: 'separator' },
        { role: 'quit', label: 'Quit' },
      ],
    },
    // On macOS copy/paste shortcuts don't work without a menu.
    ...(process.platform === 'darwin' ? [{ role: 'editMenu' } as MenuItemConstructorOptions] : []),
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
    {
      label: 'Help',
      submenu: [
        { label: 'Check for Updates…', click: () => mainWindow?.webContents.send('syntex:check-updates') },
        { type: 'separator' },
        {
          label: 'About SynTeX',
          click: () =>
            void dialog.showMessageBox({
              title: 'SynTeX',
              message: `SynTeX ${app.getVersion()}`,
              detail: `AI-assisted LaTeX editor that runs locally.\n\nProjects: ${projectsDir}`,
            }),
        },
      ],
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

// Opens a project folder in the file manager. Only folders: opening a file could run it.
ipcMain.handle('syntex:show-folder', (e, path: unknown) => {
  if (!isLocal(e.senderFrame?.url ?? '') || typeof path !== 'string') return false;
  try {
    if (!statSync(path).isDirectory()) return false;
  } catch {
    return false;
  }
  void shell.openPath(path);
  return true;
});

// Restarts after an update was installed; only the SynTeX interface may ask.
// Opens one of SynTeX's own pages in the system browser (choosing from Google Drive needs the
// browser's Google sign-in).
ipcMain.handle('syntex:open-in-browser', (e, url: unknown) => {
  if (!isLocal(e.senderFrame?.url ?? '') || typeof url !== 'string' || !isLocal(url)) return false;
  void shell.openExternal(url);
  return true;
});

ipcMain.handle('syntex:restart', (e) => {
  if (!isLocal(e.senderFrame?.url ?? '')) return;
  app.relaunch();
  app.quit();
});

async function main() {
  try {
    const projectsDir = configureEnvironment();
    serverUrl = await startBackend();
    buildMenu(projectsDir);
    createWindow();
  } catch (err) {
    dialog.showErrorBox('SynTeX couldn\'t start', err instanceof Error ? (err.stack ?? err.message) : String(err));
    app.quit();
  }
}
