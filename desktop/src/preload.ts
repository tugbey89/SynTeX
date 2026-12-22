// Only a few desktop functions are exposed to the interface; the rest of Node and Electron stays closed.
import { contextBridge, ipcRenderer, webFrame } from 'electron';

/** Words added to the dictionary: isWordMisspelled doesn't know them */
let added = new Set<string>();
const loadAdded = async () => {
  added = new Set(await ipcRenderer.invoke('syntex:spelling-words'));
};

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
  /** Spell checking on or off, with these dictionaries; resolves to the ones in use. */
  setSpelling: async (on: boolean, languages: string[]): Promise<string[]> => {
    const used = await ipcRenderer.invoke('syntex:spelling', on, languages);
    await loadAdded();
    return used;
  },
  /** Suggestions for a misspelled word; null when it's spelled right. */
  misspelled: (word: string): string[] | null => (!added.has(word) && webFrame.isWordMisspelled(word) ? webFrame.getWordSuggestions(word) : null),
  addWord: async (word: string): Promise<void> => {
    await ipcRenderer.invoke('syntex:spelling-add', word);
    await loadAdded();
    added.add(word);
  },
  /** Restarts SynTeX (after an update). */
  restart: (): Promise<void> => ipcRenderer.invoke('syntex:restart'),
});
