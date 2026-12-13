// Only a few desktop functions are exposed to the interface; the rest of Node and Electron stays closed.
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('syntexDesktop', {
  /** Opens the system folder picker; null if cancelled. */
  pickFolder: (): Promise<string | null> => ipcRenderer.invoke('syntex:pick-folder'),
  /** Called when "Open Folder…" is chosen from the menu; call the returned function to stop listening. */
  onOpenFolder: (cb: () => void) => {
    const handler = () => cb();
    ipcRenderer.on('syntex:open-folder', handler);
    return () => ipcRenderer.removeListener('syntex:open-folder', handler);
  },
  /** Called when "Check for Updates…" is chosen from the menu; call the returned function to stop listening. */
  onCheckUpdates: (cb: () => void) => {
    const handler = () => cb();
    ipcRenderer.on('syntex:check-updates', handler);
    return () => ipcRenderer.removeListener('syntex:check-updates', handler);
  },
  /** Opens a folder in the file manager; false if it isn't a folder. */
  showFolder: (path: string): Promise<boolean> => ipcRenderer.invoke('syntex:show-folder', path),
  /** Opens one of SynTeX's own pages in the system browser; false if refused. */
  openInBrowser: (url: string): Promise<boolean> => ipcRenderer.invoke('syntex:open-in-browser', url),
  /** Restarts SynTeX (after an update). */
  restart: (): Promise<void> => ipcRenderer.invoke('syntex:restart'),
});
