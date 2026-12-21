import { useSyncExternalStore } from 'react';
import { DEFAULT_TARGET, isTargetLanguage } from '../../../shared/languages.ts';

/** Translating text on the PDF (drag over it, or Alt+double-click a word): off unless turned on in the settings */
const KEY = 'syntex.pdfTranslate';
/** The language it is translated into, chosen in the settings or in the popup */
const TARGET_KEY = 'syntex.pdfTranslate.target';
const listeners = new Set<() => void>();

export const pdfTranslateOn = () => localStorage.getItem(KEY) === '1';

const target = () => {
  const saved = localStorage.getItem(TARGET_KEY);
  return isTargetLanguage(saved) ? saved : DEFAULT_TARGET;
};

function save(key: string, value: string) {
  localStorage.setItem(key, value);
  listeners.forEach((l) => l());
}

export const setPdfTranslate = (on: boolean) => save(KEY, on ? '1' : '0');
export const setTranslateTarget = (code: string) => save(TARGET_KEY, code);

function subscribe(l: () => void) {
  listeners.add(l);
  // Another window of the app changed it
  const onStorage = (e: StorageEvent) => (e.key === KEY || e.key === TARGET_KEY) && l();
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(l);
    window.removeEventListener('storage', onStorage);
  };
}

export const usePdfTranslate = () => useSyncExternalStore(subscribe, pdfTranslateOn);
export const useTranslateTarget = () => useSyncExternalStore(subscribe, target);
