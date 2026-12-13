// Google Picker: Google's own file chooser, loaded from apis.google.com. With the drive.file scope
// SynTeX can only open files it created or that the user picked here, so co-authors pick the
// shared project's folder (and, if needed, its files) with it.
//
// In the desktop app the Picker can't run in SynTeX's window: it needs a Google sign-in there, and
// Google sends sign-ins to the system browser. So the app opens SynTeX's pick page (PickPage) in
// the system browser, where the user is signed in, and waits for the choice it reports.
import { api } from '../api';
import { desktop } from '../desktop';
import { keys } from './platform';

interface PickerDoc {
  id: string;
  name: string;
  mimeType: string;
}

/* Minimal typings for the parts of the Picker API used here. */
interface PickerBuilder {
  addView(v: unknown): PickerBuilder;
  setOAuthToken(t: string): PickerBuilder;
  setDeveloperKey(k: string): PickerBuilder;
  setAppId(id: string): PickerBuilder;
  setTitle(t: string): PickerBuilder;
  enableFeature(f: unknown): PickerBuilder;
  setCallback(cb: (data: { action: string; docs?: PickerDoc[] }) => void): PickerBuilder;
  build(): { setVisible(v: boolean): void };
}
interface DocsView {
  setIncludeFolders(b: boolean): DocsView;
  setSelectFolderEnabled(b: boolean): DocsView;
  setMimeTypes(m: string): DocsView;
  setParent(id: string): DocsView;
  setMode(m: unknown): DocsView;
}
interface PickerNamespace {
  PickerBuilder: new () => PickerBuilder;
  DocsView: new (viewId?: unknown) => DocsView;
  ViewId: { FOLDERS: unknown; DOCS: unknown };
  DocsViewMode: { LIST: unknown };
  Feature: { MULTISELECT_ENABLED: unknown; SUPPORT_DRIVES: unknown };
  Action: { PICKED: string; CANCEL: string };
}
type W = Window & { gapi?: { load(name: string, cb: () => void): void }; google?: { picker?: PickerNamespace } };

let loading: Promise<PickerNamespace> | null = null;

function loadPicker(): Promise<PickerNamespace> {
  loading ??= new Promise<PickerNamespace>((resolve, reject) => {
    const w = window as W;
    const ready = () => w.gapi!.load('picker', () => (w.google?.picker ? resolve(w.google.picker) : reject(new Error('Google Picker didn\'t load'))));
    if (w.gapi) return ready();
    const s = document.createElement('script');
    s.src = 'https://apis.google.com/js/api.js';
    s.async = true;
    s.onload = ready;
    s.onerror = () => {
      loading = null;
      reject(new Error('Couldn\'t load the Google Picker (are you online?)'));
    };
    document.head.appendChild(s);
  });
  return loading;
}

const FOLDER = 'application/vnd.google-apps.folder';

/** Whether choosing happens in the system browser rather than in this window. */
export const picksInBrowser = !!desktop?.openInBrowser;

/**
 * Lets the user choose from Drive. kind "folder": choose one folder (the shared project). kind
 * "files": choose files inside `parent` (several at once), to give SynTeX access to files it can't
 * open yet. Resolves with the picked items, or [] if cancelled (also when `signal` aborts).
 */
export async function pickFromDrive(kind: 'folder' | 'files', parent?: string, signal?: AbortSignal): Promise<PickerDoc[]> {
  return picksInBrowser ? pickInBrowser(kind, parent, signal) : showPicker(kind, parent);
}

async function pickInBrowser(kind: 'folder' | 'files', parent: string | undefined, signal?: AbortSignal): Promise<PickerDoc[]> {
  const { id, url } = await api.googlePickStart(kind, parent);
  if (!(await desktop!.openInBrowser!(url))) throw new Error('Couldn\'t open the browser');
  while (!signal?.aborted) {
    const docs = await api.googlePickResult(id);
    if (docs) return docs;
    await new Promise<void>((r) => {
      const t = window.setTimeout(done, 1000);
      function done() {
        window.clearTimeout(t);
        signal?.removeEventListener('abort', done);
        r();
      }
      signal?.addEventListener('abort', done);
    });
  }
  await api.googlePickCancel(id).catch(() => {});
  return [];
}

/** Opens Google's Picker in this page. */
export async function showPicker(kind: 'folder' | 'files', parent?: string): Promise<PickerDoc[]> {
  const [picker, cfg] = await Promise.all([loadPicker(), api.googlePicker()]);
  return new Promise((resolve) => {
    let view: DocsView;
    if (kind === 'folder') {
      view = new picker.DocsView(picker.ViewId.FOLDERS).setIncludeFolders(true).setSelectFolderEnabled(true).setMimeTypes(FOLDER);
    } else {
      view = new picker.DocsView().setIncludeFolders(true).setSelectFolderEnabled(true).setMode(picker.DocsViewMode.LIST);
      if (parent) view = view.setParent(parent);
    }
    let b = new picker.PickerBuilder()
      .addView(view)
      .setOAuthToken(cfg.token)
      .setDeveloperKey(cfg.apiKey)
      .setTitle(kind === 'folder' ? 'Choose the shared SynTeX project folder' : keys('Select everything here (Ctrl+A) so SynTeX can open the project\'s files'))
      .enableFeature(picker.Feature.SUPPORT_DRIVES)
      .setCallback((data) => {
        if (data.action === picker.Action.PICKED) resolve(data.docs ?? []);
        else if (data.action === picker.Action.CANCEL) resolve([]);
      });
    if (cfg.appId) b = b.setAppId(cfg.appId);
    if (kind === 'files') b = b.enableFeature(picker.Feature.MULTISELECT_ENABLED);
    b.build().setVisible(true);
  });
}
