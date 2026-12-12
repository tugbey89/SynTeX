// Only two desktop functions are exposed to the interface; the rest of Node and Electron stays closed.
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
});
