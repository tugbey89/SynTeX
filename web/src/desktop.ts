/** Functions the desktop app (Electron preload) exposes to the interface; null in the browser. */
export interface SyntexDesktop {
  pickFolder(): Promise<string | null>;
  onOpenFolder(cb: () => void): () => void;
  // Optional: missing when the desktop bundle is older than the interface.
  onCheckUpdates?(cb: () => void): () => void;
  showFolder?(path: string): Promise<boolean>;
  restart?(): Promise<void>;
  openInBrowser?(url: string): Promise<boolean>;
}

export const desktop: SyntexDesktop | null =
  (window as unknown as { syntexDesktop?: SyntexDesktop }).syntexDesktop ?? null;
