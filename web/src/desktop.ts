/** Functions the desktop app (Electron preload) exposes to the interface; null in the browser. */
export interface SyntexDesktop {
  pickFolder(): Promise<string | null>;
  onOpenFolder(cb: () => void): () => void;
  // Optional: missing when the desktop bundle is older than the interface.
  onCheckUpdates?(cb: () => void): () => void;
  showFolder?(path: string): Promise<boolean>;
  restart?(): Promise<void>;
  /** Spell checking: on or off, and the dictionaries; resolves to the ones in use (none: not available here) */
  setSpelling?(on: boolean, languages: string[]): Promise<string[]>;
  /** Suggestions for a misspelled word; null when it's spelled right */
  misspelled?(word: string): string[] | null;
  /** Adds a word to the user's dictionary */
  addWord?(word: string): Promise<void>;
  openInBrowser?(url: string): Promise<boolean>;
}

export const desktop: SyntexDesktop | null =
  (window as unknown as { syntexDesktop?: SyntexDesktop }).syntexDesktop ?? null;
