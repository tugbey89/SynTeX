import { memo, useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { GlobalWorkerOptions, getDocument, type PDFDocumentLoadingTask, type PDFDocumentProxy } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { keys } from '../lib/platform';
import { Icon } from './Icon';

GlobalWorkerOptions.workerSrc = workerUrl;

/** A rectangle in PDF points (bp), relative to the page's top-left corner. */
export interface PdfBox {
  page: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PdfViewerHandle {
  /** Scroll the boxes into view and briefly highlight them (source → PDF). */
  showBoxes(boxes: PdfBox[]): void;
}

interface Props {
  ref?: Ref<PdfViewerHandle>;
  url: string | null;
  /** On double-click: page number and PDF point (PDF → source). */
  onInverse?: (page: number, x: number, y: number) => void;
  /** "Save PDF": into the project folder */
  onSave?: () => void;
}

const HIGHLIGHT_MS = 2500;

export const PdfViewer = memo(function PdfViewer({ ref, url, onInverse, onSave }: Props) {
  const scroller = useRef<HTMLDivElement>(null);
  const pagesHost = useRef<HTMLDivElement>(null);
  const docRef = useRef<PDFDocumentProxy | null>(null);
  const taskRef = useRef<PDFDocumentLoadingTask | null>(null);
  const generation = useRef(0);
  const [zoom, setZoom] = useState(1);
  const [pageCount, setPageCount] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const onInverseRef = useRef(onInverse);
  onInverseRef.current = onInverse;

  /** Renders all pages into a new layer and swaps it in when done (no flicker). */
  const render = useCallback(async () => {
    const doc = docRef.current;
    const host = pagesHost.current;
    const sc = scroller.current;
    if (!doc || !host || !sc) return;
    const gen = ++generation.current;
    const available = sc.clientWidth - 32;
    const dpr = window.devicePixelRatio || 1;
    const layer = document.createElement('div');
    layer.className = 'pdf-pages';

    try {
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      if (gen !== generation.current) return;
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: (available / base.width) * zoom });
      const wrap = document.createElement('div');
      wrap.className = 'pdf-page-wrap';
      wrap.dataset.page = String(i);
      wrap.dataset.scale = String(viewport.scale);
      wrap.style.width = `${Math.floor(viewport.width)}px`;
      wrap.style.height = `${Math.floor(viewport.height)}px`;
      wrap.title = 'Double-click to jump to the source line';
      const canvas = document.createElement('canvas');
      canvas.className = 'pdf-page';
      canvas.width = Math.floor(viewport.width * dpr);
      canvas.height = Math.floor(viewport.height * dpr);
      canvas.style.width = `${Math.floor(viewport.width)}px`;
      canvas.style.height = `${Math.floor(viewport.height)}px`;
      wrap.appendChild(canvas);
      layer.appendChild(wrap);
      await page.render({
        canvas,
        viewport,
        transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
      }).promise;
      if (gen !== generation.current) return;
    }
    } catch (e) {
      // If a newer render started, the old one's error doesn't matter.
      if (gen === generation.current) setError((e as Error).message);
      return;
    }

    const ratio = sc.scrollHeight > 0 ? sc.scrollTop / sc.scrollHeight : 0;
    host.replaceChildren(layer);
    sc.scrollTop = ratio * sc.scrollHeight;
  }, [zoom]);

  useEffect(() => {
    if (!url) return;
    let cancelled = false;
    const task = getDocument({ url });
    task.promise
      .then((doc) => {
        if (cancelled) return task.destroy();
        const oldTask = taskRef.current;
        docRef.current = doc;
        taskRef.current = task;
        setPageCount(doc.numPages);
        setError(null);
        return render().finally(() => oldTask?.destroy());
      })
      .catch((e: Error) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
    // render is deliberately not a dependency: zoom changes are handled by the effect below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url]);

  useEffect(() => {
    render();
  }, [render]);

  useImperativeHandle(ref, () => ({
    showBoxes(boxes) {
      const host = pagesHost.current;
      const sc = scroller.current;
      if (!host || !sc || !boxes.length) return;
      host.querySelectorAll('.pdf-highlight').forEach((el) => el.remove());
      let first: HTMLElement | null = null;
      for (const b of boxes) {
        const wrap = host.querySelector<HTMLElement>(`.pdf-page-wrap[data-page="${b.page}"]`);
        if (!wrap) continue;
        const k = Number(wrap.dataset.scale);
        const pad = 2;
        const el = document.createElement('div');
        el.className = 'pdf-highlight';
        el.style.left = `${b.x * k - pad}px`;
        el.style.top = `${b.y * k - pad}px`;
        el.style.width = `${b.w * k + 2 * pad}px`;
        el.style.height = `${b.h * k + 2 * pad}px`;
        wrap.appendChild(el);
        first ??= el;
        window.setTimeout(() => el.remove(), HIGHLIGHT_MS);
      }
      if (first) {
        // Center the highlighted spot in the visible area
        const r = first.getBoundingClientRect();
        const s = sc.getBoundingClientRect();
        sc.scrollTo({ top: sc.scrollTop + r.top - s.top - sc.clientHeight / 3, behavior: 'smooth' });
      }
    },
  }));

  const onDoubleClick = (e: React.MouseEvent) => {
    const wrap = (e.target as HTMLElement).closest<HTMLElement>('.pdf-page-wrap');
    if (!wrap || !onInverseRef.current) return;
    const rect = wrap.getBoundingClientRect();
    const k = Number(wrap.dataset.scale);
    window.getSelection()?.removeAllRanges();
    onInverseRef.current(Number(wrap.dataset.page), (e.clientX - rect.left) / k, (e.clientY - rect.top) / k);
  };

  useEffect(() => {
    const sc = scroller.current;
    if (!sc) return;
    let t: number | undefined;
    let lastWidth = sc.clientWidth;
    const ro = new ResizeObserver(() => {
      if (Math.abs(sc.clientWidth - lastWidth) < 4) return;
      lastWidth = sc.clientWidth;
      clearTimeout(t);
      t = window.setTimeout(() => render(), 150);
    });
    ro.observe(sc);
    return () => ro.disconnect();
  }, [render]);

  return (
    <div className="pdf-viewer">
      <div className="pdf-toolbar">
        <button className="pane-btn icon-only" onClick={() => setZoom((z) => Math.max(0.3, +(z - 0.1).toFixed(2)))} title="Zoom out">
          <Icon name="minus" size={15} />
        </button>
        <span className="zoom-label">{Math.round(zoom * 100)}%</span>
        <button className="pane-btn icon-only" onClick={() => setZoom((z) => Math.min(3, +(z + 0.1).toFixed(2)))} title="Zoom in">
          <Icon name="plus" size={15} />
        </button>
        <button className="pane-btn" onClick={() => setZoom(1)} title="Fit to width">
          <Icon name="fit" size={14} /> Fit
        </button>
        <span className="spacer" />
        {pageCount > 0 && <span className="muted">{pageCount} {pageCount === 1 ? "page" : "pages"}</span>}
        {url && (
          <>
            {onSave && (
              <button className="pane-btn accent" onClick={onSave} title="Save the PDF in the project folder (named after the project; replaces the previous one)">
                <Icon name="download" size={14} /> Save PDF
              </button>
            )}
            <a href={url} target="_blank" rel="noreferrer" className="pane-btn" title="Open the PDF in a new window">
              <Icon name="external" size={14} /> Open
            </a>
          </>
        )}
      </div>
      <div className="pdf-scroll" ref={scroller}>
        {!url && <div className="placeholder">No PDF yet. Press {keys('Ctrl+S')} to compile.</div>}
        {error && <div className="placeholder error">Couldn't load the PDF: {error}</div>}
        <div ref={pagesHost} onDoubleClick={onDoubleClick} />
      </div>
    </div>
  );
});
