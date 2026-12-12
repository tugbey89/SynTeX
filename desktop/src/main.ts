// SynTeX masaüstü uygulaması: Fastify sunucusunu bu süreçte başlatır ve arayüzü
// bir Electron penceresinde açar. Sunucu yalnızca 127.0.0.1'den erişilebilir.
import { BrowserWindow, Menu, app, dialog, shell, type MenuItemConstructorOptions } from 'electron';
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const HERE = import.meta.dirname; // desktop/dist (geliştirme) ya da app.asar/dist (paket)
const REPO_ROOT = join(HERE, '..', '..'); // yalnızca paketlenmemişken anlamlı

/**
 * Sabit bir port tercih edilir: arayüz ayarlarını (son proje, bölme oranı…) localStorage'da
 * tutar ve localStorage adrese (port dahil) bağlıdır. Port doluysa rastgele bir port alınır.
 */
const PREFERRED_PORT = 41731;

let serverUrl = '';
let mainWindow: BrowserWindow | null = null;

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

// --- Ortam ----------------------------------------------------------------

function configureEnvironment(): string {
  const projects = process.env.SYNTEX_PROJECTS ?? join(app.getPath('documents'), 'SynTeX');
  if (!existsSync(projects)) {
    mkdirSync(projects, { recursive: true });
    importRepoProjects(projects);
  }
  process.env.SYNTEX_PROJECTS = projects;

  const resources = app.isPackaged ? process.resourcesPath : null;
  process.env.SYNTEX_WEB_DIST ??= resources ? join(resources, 'web') : join(REPO_ROOT, 'web', 'dist');

  const exe = process.platform === 'win32' ? 'tectonic.exe' : 'tectonic';
  const bundled = resources ? join(resources, 'bin', exe) : join(REPO_ROOT, 'bin', exe);
  if (!process.env.TECTONIC && existsSync(bundled)) process.env.TECTONIC = bundled;

  return projects;
}

/**
 * Geliştirme sürümü ilk kez açıldığında depodaki projects/ klasörünü yeni yere kopyalar
 * (taşımaz: depodaki kopya olduğu gibi kalır). Derleme çıktıları ve çöp kutusu atlanır.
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
  // Ortam değişkenleri sunucu modülü yüklenmeden ayarlanmalı (paths.ts onları yüklenirken okur).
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

// --- Pencere --------------------------------------------------------------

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
    /* pencere konumu kaydedilemezse önemli değil */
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
    // Paketlenmiş uygulamada simgeyi electron-builder yerleştirir.
    icon: app.isPackaged ? undefined : join(HERE, '..', 'build', 'icon.png'),
    show: false,
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  });
  mainWindow = win;
  if (b.maximized) win.maximize();
  win.once('ready-to-show', () => win.show());
  win.on('close', () => saveBounds(win));
  win.on('closed', () => (mainWindow = null));

  // Kaynak bağlantıları (doi.org, dergi rehberleri) sistem tarayıcısında; PDF ayrı pencerede açılır.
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

  // Arayüz kaydedilmemiş değişiklik varken beforeunload ile çıkışı durdurur; Electron'da
  // bunu kullanıcıya sormak bize düşer (yoksa pencere sessizce kapanmaz).
  win.webContents.on('will-prevent-unload', (e) => {
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning',
      buttons: ['Kaydetmeden çık', 'İptal'],
      defaultId: 1,
      cancelId: 1,
      title: 'SynTeX',
      message: 'Kaydedilmemiş değişiklikler var',
      detail: 'Devam edersen son kayıttan sonraki değişiklikler kaybolur.',
    });
    if (choice === 0) e.preventDefault();
  });

  void win.loadURL(serverUrl);
}

function buildMenu(projectsDir: string) {
  const template: MenuItemConstructorOptions[] = [
    {
      label: 'Dosya',
      submenu: [
        { label: 'Projeler klasörünü aç', click: () => void shell.openPath(projectsDir) },
        { type: 'separator' },
        { role: 'quit', label: 'Çıkış' },
      ],
    },
    // macOS'ta kopyala/yapıştır kısayolları menü olmadan çalışmaz.
    ...(process.platform === 'darwin' ? [{ role: 'editMenu' } as MenuItemConstructorOptions] : []),
    {
      label: 'Görünüm',
      submenu: [
        { role: 'reload', label: 'Yeniden yükle' },
        { role: 'toggleDevTools', label: 'Geliştirici araçları' },
        { type: 'separator' },
        { role: 'resetZoom', label: 'Gerçek boyut' },
        { role: 'zoomIn', label: 'Yakınlaştır' },
        { role: 'zoomOut', label: 'Uzaklaştır' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: 'Tam ekran' },
      ],
    },
    {
      label: 'Yardım',
      submenu: [
        {
          label: 'SynTeX hakkında',
          click: () =>
            void dialog.showMessageBox({
              title: 'SynTeX',
              message: `SynTeX ${app.getVersion()}`,
              detail: `AI destekli, yerel çalışan LaTeX editörü.\n\nProjeler: ${projectsDir}`,
            }),
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function main() {
  try {
    const projectsDir = configureEnvironment();
    serverUrl = await startBackend();
    buildMenu(projectsDir);
    createWindow();
  } catch (err) {
    dialog.showErrorBox('SynTeX başlatılamadı', err instanceof Error ? (err.stack ?? err.message) : String(err));
    app.quit();
  }
}
