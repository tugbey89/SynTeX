import { useSyncExternalStore } from 'react';

/** Translating text on the PDF (drag over it, or Alt+double-click a word): on unless turned off in the settings */
const KEY = 'syntex.pdfTranslate';
const listeners = new Set<() => void>();

export const pdfTranslateOn = () => localStorage.getItem(KEY) !== '0';

export function setPdfTranslate(on: boolean) {
  localStorage.setItem(KEY, on ? '1' : '0');
  listeners.forEach((l) => l());
}

function subscribe(l: () => void) {
  listeners.add(l);
  // Another window of the app changed it
  const onStorage = (e: StorageEvent) => e.key === KEY && l();
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(l);
    window.removeEventListener('storage', onStorage);
  };
}

export const usePdfTranslate = () => useSyncExternalStore(subscribe, pdfTranslateOn);
