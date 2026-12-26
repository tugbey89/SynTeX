import { GlobalWorkerOptions, getDocument } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

GlobalWorkerOptions.workerSrc = workerUrl;

/** More than any paper or thesis has; a longer book is read up to here */
const MAX_PAGES = 1000;

/** A PDF's text, page by page, with its line breaks. */
export async function readPdfText(source: string | ArrayBuffer, signal?: AbortSignal): Promise<string[]> {
  // pdf.js takes the data over, so it gets a copy
  const task = getDocument({ ...(typeof source === 'string' ? { url: source } : { data: source.slice(0) }), disableFontFace: true });
  const stop = () => void task.destroy().catch(() => {});
  signal?.addEventListener('abort', stop);
  try {
    const doc = await task.promise;
    const pages: string[] = [];
    for (let n = 1; n <= Math.min(doc.numPages, MAX_PAGES); n++) {
      signal?.throwIfAborted();
      const page = await doc.getPage(n);
      const { items } = await page.getTextContent();
      let text = '';
      for (const item of items) if ('str' in item) text += item.str + (item.hasEOL ? '\n' : '');
      pages.push(text);
      page.cleanup();
    }
    return pages;
  } finally {
    signal?.removeEventListener('abort', stop);
    stop();
  }
}
