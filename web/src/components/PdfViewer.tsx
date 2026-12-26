import { memo, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type ReactNode, type Ref } from 'react';
import { GlobalWorkerOptions, getDocument, type PDFDocumentLoadingTask, type PDFDocumentProxy, type PDFPageProxy, type RenderTask } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { CiteEntry } from '../lib/bibDisplay';
import { detectOnPage } from '../../../shared/languages.ts';
import { WORD_RE, findInGlyphs, glyphNear, rangeBoxes, selectRange, sentenceAround, textOf, wordAt, type Box, type Glyph, type TextSelection, type WordHit } from '../../../shared/pdfWords.ts';
import { addLinkLayer, bibliographyOrder, resolveDest } from '../lib/pdfLinks';
import { pageGlyphs } from '../lib/pdfText';
import { SelectionPopup, type PdfAsk, type PdfSelection } from './PdfAsk';
import { usePdfTranslate } from '../lib/pdfTranslate';
import { keys } from '../lib/platform';
import { CitePopup, type CiteLinkInfo } from './CitePopup';
import { Icon } from './Icon';
import { PassagePopup } from './PassagePopup';
import { WordPopup } from './WordPopup';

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

/** A place the searched text stands: a page (from 1) and its boxes there */
interface FindHit {
  page: number;
  boxes: Box[];
}
const MAX_HITS = 2000;

interface Props {
  ref?: Ref<PdfViewerHandle>;
  url: string | null;
  /** On double-click: page number and PDF point (PDF → source). */
  onInverse?: (page: number, x: number, y: number) => void;
  /** "Save PDF": into the project folder */
  onSave?: () => void;
  /** The .bib entry of a citation key, for the popup over the PDF's citations */
  lookupCite?: (key: string) => CiteEntry | null;
  /** Open the .bib file at this entry */
  onShowInBib?: (entry: CiteEntry) => void;
  /** Asking AI about text selected in the PDF */
  ask?: PdfAsk;
  /** At the start of the bar above the pages */
  lead?: ReactNode;
  /** A passage to show and mark once the PDF is open; a new object shows it again */
  start?: PdfStart | null;
}

export interface PdfStart {
  /** From 1; null: the page isn't known */
  page: number | null;
  text: string;
}

type PopupPos = { left: number; top: number; above: boolean; width: number };

interface OpenWord {
  word: string;
  context: string;
  /** Its language, when the sentence or the page tells */
  source: string | null;
  selection: PdfSelection;
  pos: PopupPos;
}

interface OpenPassage {
  /** Its language, when the page tells */
  source: string | null;
  selection: PdfSelection;
  pos: PopupPos;
  /** Only to ask about: translating is off, or there's nothing to translate (a formula) */
  plain: boolean;
}

interface OpenCite {
  links: CiteLinkInfo[];
  index: number;
  pos: { left: number; top: number; above: boolean; width: number };
}

/** Hover this long over a citation before its popup opens; leave for this long before it closes */
const CITE_OPEN_MS = 250;
const CITE_CLOSE_MS = 350;

const HIGHLIGHT_MS = 2500;

/** A page's tooltip: what a double-click does, and how to translate when that's on */
const pageTitle = (translate: boolean) =>
  translate
    ? `Double-click: jump to the source line\nDrag over text: translate it, or ask AI about it\n${keys('Alt+double-click')}: translate the word`
    : 'Double-click: jump to the source line\nDrag over text: ask AI about it, or copy it';

/**
 * Shifts each page canvas by the sub-pixel remainder of its position. The panes are sized in
 * percent and the pages are centered, so a canvas often lands half a pixel off; the browser then
 * resamples it and smears thin strokes (such as the bar of an "e") across two pixels.
 */
function snapCanvases(canvases: HTMLCanvasElement[]) {
  const dpr = window.devicePixelRatio || 1;
  // Read all positions before writing any, so the layout is computed once.
  for (const c of canvases) c.style.transform = '';
  const rects = canvases.map((c) => c.getBoundingClientRect());
  canvases.forEach((c, i) => {
    const r = rects[i];
    const dx = (Math.round(r.left * dpr) - r.left * dpr) / dpr;
    const dy = (Math.round(r.top * dpr) - r.top * dpr) / dpr;
    if (Math.abs(dx) > 0.001 || Math.abs(dy) > 0.001) c.style.transform = `translate(${dx}px, ${dy}px)`;
  });
}

const snapToPixels = (root: HTMLElement) => snapCanvases([...root.querySelectorAll<HTMLCanvasElement>('canvas.pdf-page')]);

/**
 * A page of the PDF shown. Only pages near the visible part are drawn; a page scrolled far away
 * gives its canvas back. Drawing every page (tens of MB each on a sharp screen) took hundreds of
 * MB for a long paper, twice over while the new PDF replaced the old one.
 */
interface PageSlot {
  wrap: HTMLDivElement;
  page: PDFPageProxy;
  viewport: ReturnType<PDFPageProxy['getViewport']>;
  /** Canvas size in device pixels */
  pw: number;
  ph: number;
  canvas: HTMLCanvasElement | null;
  task: RenderTask | null;
  drawing: Promise<void> | null;
}

/** Pages within this much of the visible part (one and a half screens above and below) are drawn. */
const DRAW_MARGIN = '150% 0px';

/** Draws a page that isn't drawn yet. */
function drawPage(slot: PageSlot, current: () => boolean): Promise<void> {
  if (slot.canvas) return Promise.resolve();
  if (slot.drawing) return slot.drawing;
  const dpr = window.devicePixelRatio || 1;
  const { wrap, page, viewport, pw, ph } = slot;
  const canvas = document.createElement('canvas');
  canvas.className = 'pdf-page';
  canvas.width = pw;
  canvas.height = ph;
  // The canvas's CSS size is exactly its pixel size / dpr, so one canvas pixel is one screen pixel.
  canvas.style.width = `${pw / dpr}px`;
  canvas.style.height = `${ph / dpr}px`;
  const task = page.render({ canvas, viewport, transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined });
  slot.task = task;
  const drawing = task.promise
    .then(async () => {
      if (slot.task !== task || !current()) {
        canvas.width = canvas.height = 0;
        page.cleanup();
        return;
      }
      slot.task = null;
      wrap.prepend(canvas);
      wrap.classList.remove('pending');
      slot.canvas = canvas;
      if (wrap.isConnected) snapCanvases([canvas]);
      // Links are a nicety: a page whose annotations can't be read still shows.
      await addLinkLayer(wrap, page, viewport).catch(() => {});
      // Released meanwhile: the links go with the canvas.
      if (slot.canvas !== canvas) wrap.querySelectorAll('.pdf-link').forEach((el) => el.remove());
    })
    .catch(() => {
      /* cancelled: the page was released or a newer PDF came */
      canvas.width = canvas.height = 0;
      page.cleanup();
    })
    .finally(() => {
      if (slot.drawing === drawing) slot.drawing = null;
    });
  slot.drawing = drawing;
  return drawing;
}

/** Gives a page's canvas back; it's drawn again when it comes near the visible part. */
function releasePage(slot: PageSlot) {
  slot.task?.cancel();
  slot.task = null;
  slot.drawing = null;
  if (slot.canvas) {
    // A zero-size canvas frees its memory at once, without waiting for garbage collection.
    slot.canvas.width = slot.canvas.height = 0;
    slot.canvas.remove();
    slot.canvas = null;
    slot.wrap.querySelectorAll('.pdf-link').forEach((el) => el.remove());
    slot.wrap.classList.add('pending');
    slot.page.cleanup();
  }
}

export const PdfViewer = memo(function PdfViewer({ ref, url, onInverse, onSave, lookupCite, onShowInBib, ask, lead, start }: Props) {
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
  const [cite, setCite] = useState<OpenCite | null>(null);
  const openTimer = useRef<number | undefined>(undefined);
  const closeTimer = useRef<number | undefined>(undefined);
  const [word, setWord] = useState<OpenWord | null>(null);
  const [passage, setPassage] = useState<OpenPassage | null>(null);
  /** Something was asked in the open popup: it stays while the pages are laid out again */
  const asked = useRef(false);
  /** Translating by dragging over the text or Alt+double-clicking a word (can be turned off in the settings) */
  const translate = usePdfTranslate();
  const translateRef = useRef(translate);
  translateRef.current = translate;
  /** Each page's characters, read once per PDF for the word popup */
  const glyphs = useRef<{ doc: PDFDocumentProxy; pages: Map<number, Promise<Glyph[]>> } | null>(null);

  // --- Search in the PDF ---
  const [finding, setFinding] = useState(false);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<FindHit[]>([]);
  const [hit, setHit] = useState(0);
  const findInput = useRef<HTMLInputElement>(null);
  const viewer = useRef<HTMLDivElement>(null);
  /** Bumped when another PDF is shown, and when the pages are laid out again */
  const [docVersion, setDocVersion] = useState(0);
  const [layoutVersion, setLayoutVersion] = useState(0);
  /** The hit to scroll to; zooming or compiling again only draws the marks */
  const scrollToHit = useRef(false);
  /** The `start` passage already shown */
  const shownStart = useRef<PdfStart | null>(null);

  /** The pages on screen, what draws them as they come into view, and which loading task owns them */
  const shown = useRef<{ slots: PageSlot[]; observer: IntersectionObserver; task: PDFDocumentLoadingTask | null } | null>(null);
  /** True when a render was skipped because the PDF pane was hidden (TeX-only view) */
  const needsRender = useRef(false);
  /** Hover generation counter so late async citeGroup() resolutions can't pop up stale popups */
  const hoverGen = useRef(0);
  /** Active window drag listener cleanup (cleared on unmount) */
  const dragCleanup = useRef<(() => void) | null>(null);

  const releaseShown = useCallback(() => {
    const prev = shown.current;
    if (!prev) return;
    prev.observer.disconnect();
    prev.slots.forEach(releasePage);
    shown.current = null;
    if (prev.task && prev.task !== taskRef.current) {
      void prev.task.destroy().catch(() => {});
    }
  }, []);

  /**
   * Lays out all pages in a new layer, draws the ones that will be in view, and swaps the layer in
   * then (no flicker). The other pages are drawn as they're scrolled near.
   */
  const render = useCallback(async () => {
    const doc = docRef.current;
    const host = pagesHost.current;
    const sc = scroller.current;
    if (!doc || !host || !sc) return;
    const available = sc.clientWidth - 32;
    // Pane is hidden (TeX-only view): defer rendering until ResizeObserver sees a real width.
    if (available <= 0) {
      needsRender.current = true;
      return;
    }
    needsRender.current = false;
    hoverGen.current++;
    const gen = ++generation.current;
    const current = () => gen === generation.current;
    const renderTask = taskRef.current;
    const dpr = window.devicePixelRatio || 1;
    const layer = document.createElement('div');
    layer.className = 'pdf-pages';
    const slots: PageSlot[] = [];
    const ratio = sc.scrollHeight > 0 ? sc.scrollTop / sc.scrollHeight : 0;

    try {
      for (let i = 1; i <= doc.numPages; i++) {
        const page = await doc.getPage(i);
        if (!current()) return;
        const base = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: (available / base.width) * zoom });
        const pw = Math.floor(viewport.width * dpr);
        const ph = Math.floor(viewport.height * dpr);
        const wrap = document.createElement('div');
        wrap.className = 'pdf-page-wrap pending';
        wrap.dataset.page = String(i);
        wrap.dataset.scale = String(viewport.scale);
        wrap.style.width = `${pw / dpr}px`;
        wrap.style.height = `${ph / dpr}px`;
        wrap.title = pageTitle(translateRef.current);
        layer.appendChild(wrap);
        slots.push({ wrap, page, viewport, pw, ph, canvas: null, task: null, drawing: null });
      }
      // Laid out unseen (and without changing the scroll height) to find the pages that will be in view.
      layer.classList.add('staging');
      host.appendChild(layer);
      const top = ratio * layer.scrollHeight;
      const inView = slots.filter((s) => s.wrap.offsetTop < top + sc.clientHeight && s.wrap.offsetTop + s.wrap.offsetHeight > top);
      await Promise.all(inView.map((s) => drawPage(s, current)));
      if (!current()) {
        layer.remove();
        slots.forEach(releasePage);
        return;
      }
    } catch (e) {
      layer.remove();
      slots.forEach(releasePage);
      // If a newer render started, the old one's error doesn't matter.
      if (current()) setError((e as Error).message);
      return;
    }

    releaseShown();
    layer.classList.remove('staging');
    host.replaceChildren(layer);
    setCite(null);
    if (!asked.current) {
      setWord(null);
      setPassage(null);
    }
    sc.scrollTop = ratio * sc.scrollHeight;
    snapToPixels(layer);
    setLayoutVersion((v) => v + 1);

    const byWrap = new Map(slots.map((s) => [s.wrap as Element, s]));
    const observer = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const slot = byWrap.get(e.target);
          if (!slot || !current()) continue;
          if (e.isIntersecting) void drawPage(slot, current);
          else releasePage(slot);
        }
      },
      { root: sc, rootMargin: DRAW_MARGIN },
    );
    slots.forEach((s) => observer.observe(s.wrap));
    shown.current = { slots, observer, task: renderTask };
  }, [zoom, releaseShown]);

  // Full cleanup on unmount: release live pages, cancel drag listeners, and destroy PDFDocumentLoadingTask.
  useEffect(() => {
    return () => {
      generation.current++;
      dragCleanup.current?.();
      clearTimeout(openTimer.current);
      clearTimeout(closeTimer.current);
      releaseShown();
      docRef.current = null;
      glyphs.current = null;
      citeOrder.current = null;
      if (taskRef.current) {
        void taskRef.current.destroy().catch(() => {});
        taskRef.current = null;
      }
    };
  }, [releaseShown]);

  useEffect(() => {
    if (!url) {
      // No PDF (another project was opened, or it isn't compiled yet): the old pages go.
      generation.current++;
      releaseShown();
      pagesHost.current?.replaceChildren();
      docRef.current = null;
      void taskRef.current?.destroy().catch(() => {});
      taskRef.current = null;
      glyphs.current = null;
      citeOrder.current = null;
      needsRender.current = false;
      setPageCount(0);
      setError(null);
      setCite(null);
      asked.current = false;
      setWord(null);
      setPassage(null);
      return;
    }
    let cancelled = false;
    // Draw glyphs as outlines rather than through the browser's font engine: its hinting of the
    // embedded fonts drops thin strokes at screen sizes (the bar of an "e" vanished, so it read as "c").
    const task = getDocument({ url, disableFontFace: true });
    task.promise
      .then((doc) => {
        if (cancelled) return task.destroy().catch(() => {});
        const oldTask = taskRef.current;
        docRef.current = doc;
        taskRef.current = task;
        // Destroy oldTask now ONLY if shown.current isn't still referencing its pages; otherwise releaseShown destroys it.
        if (oldTask && shown.current?.task !== oldTask) void oldTask.destroy().catch(() => {});
        setPageCount(doc.numPages);
        setDocVersion((v) => v + 1);
        setError(null);
        return render();
      })
      .catch((e: Error) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
      if (taskRef.current !== task) void task.destroy().catch(() => {});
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

  /** Scroll to where a link points and flash the line there. */
  const goToDest = useCallback(async (dest: string | unknown[]) => {
    const doc = docRef.current;
    const host = pagesHost.current;
    const sc = scroller.current;
    if (!doc || !host || !sc) return;
    const target = await resolveDest(doc, dest).catch(() => null);
    if (!target) return;
    const wrap = host.querySelector<HTMLElement>(`.pdf-page-wrap[data-page="${target.page}"]`);
    if (!wrap) return;
    const k = Number(wrap.dataset.scale);
    const top = wrap.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop + target.y * k;
    sc.scrollTo({ top: top - sc.clientHeight / 4, behavior: 'smooth' });
    host.querySelectorAll('.pdf-highlight').forEach((el) => el.remove());
    const el = document.createElement('div');
    el.className = 'pdf-highlight';
    const x = Math.max(target.x * k - 3, 0);
    el.style.left = `${x}px`;
    el.style.top = `${target.y * k - 2}px`;
    el.style.width = `${Math.max(wrap.clientWidth - 2 * x, 40)}px`;
    el.style.height = `${14 * k}px`;
    wrap.appendChild(el);
    window.setTimeout(() => el.remove(), HIGHLIGHT_MS);
  }, []);

  const citeOrder = useRef<{ doc: PDFDocumentProxy; keys: Promise<string[]> } | null>(null);

  /** The citations of one bracket; a range such as [1–4] is filled in from the bibliography's order. */
  const citeGroup = async (els: HTMLElement[]): Promise<CiteLinkInfo[]> => {
    const links = els.map((e) => ({ key: e.dataset.cite ?? '', label: e.dataset.label ?? '' }));
    const doc = docRef.current;
    if (!doc || !els.some((e) => e.dataset.rangeFromPrev)) return links;
    if (citeOrder.current?.doc !== doc) citeOrder.current = { doc, keys: bibliographyOrder(doc).catch(() => []) };
    const order = await citeOrder.current.keys;
    const out: CiteLinkInfo[] = [];
    links.forEach((l, i) => {
      const a = Number(links[i - 1]?.label);
      const b = Number(l.label);
      // Only when the numbers agree with the order, so a style with other numbering isn't guessed at
      if (els[i].dataset.rangeFromPrev && b > a + 1 && order[a - 1] === links[i - 1].key && order[b - 1] === l.key) {
        for (let n = a + 1; n < b; n++) out.push({ key: order[n - 1], label: String(n) });
      }
      out.push(l);
    });
    return out;
  };

  const openCite = async (el: HTMLElement) => {
    const sc = scroller.current;
    const host = pagesHost.current;
    if (!sc || !host) return;
    const gen = ++hoverGen.current;
    const els = [...host.querySelectorAll<HTMLElement>(`.pdf-link[data-group="${el.dataset.group}"]`)];
    const links = await citeGroup(els);
    if (gen !== hoverGen.current || !el.isConnected) return;
    const s = sc.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const width = Math.min(460, sc.clientWidth - 16);
    const firstLeft = (els[0] ?? el).getBoundingClientRect().left - s.left + sc.scrollLeft;
    const left = Math.max(sc.scrollLeft + 8, Math.min(firstLeft, sc.scrollLeft + sc.clientWidth - width - 8));
    const below = s.bottom - r.bottom;
    const above = below < 320 && r.top - s.top > below;
    const top = (above ? r.top - s.top - 6 : r.bottom - s.top + 6) + sc.scrollTop;
    setCite({
      links,
      index: Math.max(links.findIndex((l) => l.key === el.dataset.cite && l.label === (el.dataset.label ?? '')), 0),
      pos: { left, top, above, width },
    });
  };

  const scheduleClose = () => {
    hoverGen.current++;
    clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(() => setCite(null), CITE_CLOSE_MS);
  };

  const onMouseOver = (e: React.MouseEvent) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>('.pdf-link[data-cite]');
    if (!el || !lookupCite) return;
    hoverGen.current++;
    clearTimeout(closeTimer.current);
    clearTimeout(openTimer.current);
    // With a popup already open, moving to another citation switches at once
    if (cite) void openCite(el);
    else openTimer.current = window.setTimeout(() => void openCite(el), CITE_OPEN_MS);
  };

  const onMouseOut = (e: React.MouseEvent) => {
    if (!(e.target as HTMLElement).closest('.pdf-link[data-cite]')) return;
    clearTimeout(openTimer.current);
    if (cite) scheduleClose();
  };

  const closeLookup = useCallback(() => {
    asked.current = false;
    pagesHost.current?.querySelectorAll('.pdf-word-mark').forEach((el) => el.remove());
    setWord(null);
    setPassage(null);
  }, []);

  // Turned on or off in the settings: the pages' tooltips follow, and an open translation closes
  useEffect(() => {
    pagesHost.current?.querySelectorAll<HTMLElement>('.pdf-page-wrap').forEach((w) => (w.title = pageTitle(translate)));
    if (!translate) closeLookup();
  }, [translate, closeLookup]);

  /** A page's characters with their boxes, read once per PDF */
  const glyphsOf = (n: number): Promise<Glyph[]> | null => {
    const doc = docRef.current;
    if (!doc) return null;
    if (glyphs.current?.doc !== doc) glyphs.current = { doc, pages: new Map() };
    let p = glyphs.current.pages.get(n);
    if (!p) {
      p = doc.getPage(n).then(pageGlyphs).catch(() => []);
      glyphs.current.pages.set(n, p);
    }
    return p;
  };

  const openFind = useCallback(() => {
    setFinding(true);
    window.setTimeout(() => {
      findInput.current?.focus();
      findInput.current?.select();
    }, 0);
  }, []);
  const closeFind = () => {
    setFinding(false);
    setQuery('');
  };

  // Ctrl+F searches the PDF when it was the last thing clicked, or the only thing shown; in the editor it searches the source.
  useEffect(() => {
    let inPdf = false;
    const onDown = (e: MouseEvent) => (inPdf = !!viewer.current?.contains(e.target as Node));
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'f') return;
      const visible = !!viewer.current?.offsetWidth;
      const editorShown = !!document.querySelector<HTMLElement>('.editor-pane')?.offsetWidth;
      if (!visible || !docRef.current || document.querySelector('.overlay') || !(inPdf || !editorShown)) return;
      e.preventDefault();
      e.stopPropagation();
      openFind();
    };
    window.addEventListener('mousedown', onDown, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [openFind]);

  // Find the text on every page, after a pause in typing
  useEffect(() => {
    if (!finding || !query.trim() || !docRef.current) {
      setHits([]);
      return;
    }
    let cancelled = false;
    const id = window.setTimeout(async () => {
      const found: FindHit[] = [];
      const pages = docRef.current?.numPages ?? 0;
      for (let n = 1; n <= pages && found.length < MAX_HITS; n++) {
        const gs = await glyphsOf(n);
        if (cancelled || !gs) return;
        for (const [a, b] of findInGlyphs(gs, query)) found.push({ page: n, boxes: rangeBoxes(gs, a, b) });
      }
      if (cancelled) return;
      // Start at the first one on the page in view, or after it
      const sc = scroller.current;
      const wraps = [...(pagesHost.current?.querySelectorAll<HTMLElement>('.pdf-page-wrap') ?? [])];
      const top = sc?.getBoundingClientRect().top ?? 0;
      const page = Number(wraps.find((w) => w.getBoundingClientRect().bottom > top + 40)?.dataset.page ?? 1);
      scrollToHit.current = true;
      setHits(found);
      setHit(Math.max(0, found.findIndex((h) => h.page >= page)));
    }, 200);
    return () => {
      cancelled = true;
      window.clearTimeout(id);
    };
    // glyphsOf only reads refs
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [finding, query, docVersion]);

  // Draw search highlight boxes only when hits or page layout change (not on every next/prev step).
  useEffect(() => {
    const host = pagesHost.current;
    if (!host) return;
    host.querySelectorAll('.pdf-find').forEach((el) => el.remove());
    hits.forEach((h, i) => {
      const wrap = host.querySelector<HTMLElement>(`.pdf-page-wrap[data-page="${h.page}"]`);
      if (!wrap) return;
      const k = Number(wrap.dataset.scale);
      for (const b of h.boxes) {
        const el = document.createElement('div');
        el.className = 'pdf-find';
        el.dataset.hit = String(i);
        el.style.left = `${b.x * k - 1}px`;
        el.style.top = `${b.y * k}px`;
        el.style.width = `${b.w * k + 2}px`;
        el.style.height = `${b.h * k}px`;
        wrap.appendChild(el);
      }
    });
  }, [hits, layoutVersion]);

  // Toggle `.current` and scroll to the active hit without rebuilding all DOM nodes.
  useEffect(() => {
    const host = pagesHost.current;
    const sc = scroller.current;
    if (!host || !sc) return;
    host.querySelectorAll('.pdf-find.current').forEach((el) => el.classList.remove('current'));
    let current: HTMLElement | null = null;
    if (hits.length) {
      host.querySelectorAll<HTMLElement>(`.pdf-find[data-hit="${hit}"]`).forEach((el) => {
        el.classList.add('current');
        current ??= el;
      });
    }
    if (current && scrollToHit.current) {
      const r = (current as HTMLElement).getBoundingClientRect();
      const s = sc.getBoundingClientRect();
      if (r.top < s.top + 20 || r.bottom > s.bottom - 20) sc.scrollTo({ top: sc.scrollTop + r.top - s.top - sc.clientHeight / 3 });
    }
    scrollToHit.current = false;
  }, [hits, hit, layoutVersion]);

  // A passage to show: marked like a search for it. Where the page has it in other words, a part of it, else just the page.
  useEffect(() => {
    if (!start || !layoutVersion || shownStart.current === start) return;
    shownStart.current = start;
    let cancelled = false;
    void (async () => {
      const words = start.text.split(/\s+/).filter(Boolean);
      const tries = [start.text, ...[12, 7, 4].flatMap((n) => (words.length > n ? [0, Math.floor((words.length - n) / 2), words.length - n].map((i) => words.slice(i, i + n).join(' ')) : []))];
      const gs = start.page ? await glyphsOf(start.page) : null;
      if (cancelled) return;
      const wrap = pagesHost.current?.querySelector<HTMLElement>(`.pdf-page-wrap[data-page="${start.page}"]`);
      const sc = scroller.current;
      if (wrap && sc) sc.scrollTop += wrap.getBoundingClientRect().top - sc.getBoundingClientRect().top;
      const found = start.text && gs ? tries.find((t) => findInGlyphs(gs, t).length) : undefined;
      setFinding(!!found);
      setQuery(found ?? '');
    })();
    return () => {
      cancelled = true;
    };
    // glyphsOf only reads refs
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [start, layoutVersion]);

  const step = (by: number) => {
    if (!hits.length) return;
    scrollToHit.current = true;
    setHit((h) => (h + by + hits.length) % hits.length);
  };

  /** Draws highlight boxes without forcing layout reads (used during mousemove drag). */
  const markBoxes = (wrap: HTMLElement, boxes: Box[]): HTMLElement[] => {
    pagesHost.current?.querySelectorAll('.pdf-word-mark').forEach((el) => el.remove());
    if (!boxes.length) return [];
    const k = Number(wrap.dataset.scale);
    return boxes.map((b) => {
      const el = document.createElement('div');
      el.className = 'pdf-word-mark';
      el.style.left = `${b.x * k - 1}px`;
      el.style.top = `${b.y * k}px`;
      el.style.width = `${b.w * k + 2}px`;
      el.style.height = `${b.h * k}px`;
      wrap.appendChild(el);
      return el;
    });
  };

  /** Marks the boxes (page points) on the page; returns where a popup below (or above) them goes */
  const markAndPlace = (wrap: HTMLElement, boxes: Box[]): PopupPos | null => {
    const sc = scroller.current;
    if (!sc || !boxes.length) return null;
    const marks = markBoxes(wrap, boxes);
    const s = sc.getBoundingClientRect();
    const r = marks[0].getBoundingClientRect();
    const width = Math.min(440, sc.clientWidth - 16);
    const left = Math.max(sc.scrollLeft + 8, Math.min(r.left - s.left + sc.scrollLeft - 12, sc.scrollLeft + sc.clientWidth - width - 8));
    const last = marks.at(-1)!.getBoundingClientRect();
    const below = s.bottom - last.bottom;
    const above = below < 300 && r.top - s.top > below;
    const top = (above ? r.top - s.top - 6 : last.bottom - s.top + 6) + sc.scrollTop;
    return { left, top, above, width };
  };

  // Zoomed, resized or compiled again while a question is being answered: the popup keeps to its text
  useEffect(() => {
    const open = word ?? passage;
    if (!asked.current || !open) return;
    const wrap = pagesHost.current?.querySelector<HTMLElement>(`.pdf-page-wrap[data-page="${open.selection.page}"]`);
    const pos = wrap && markAndPlace(wrap, open.selection.boxes);
    if (!pos) return closeLookup();
    if (word) setWord({ ...word, pos });
    if (passage) setPassage({ ...passage, pos });
    // Only when the pages are laid out again
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layoutVersion]);

  const popupAsk = useMemo<PdfAsk | undefined>(
    () =>
      ask && {
        ...ask,
        send: (selection, question) => {
          asked.current = true;
          return ask.send(selection, question);
        },
      },
    [ask],
  );

  /** The language of text on a page, as far as the page tells */
  const languageOf = (text: string, gs: Glyph[]) => detectOnPage(text, textOf(gs, 0, gs.length - 1));

  const showWord = (wrap: HTMLElement, hit: WordHit, gs: Glyph[]) => {
    const pos = markAndPlace(wrap, hit.boxes);
    if (!pos) return;
    setCite(null);
    setPassage(null);
    const selection = { text: hit.word, page: Number(wrap.dataset.page), sentence: hit.context, boxes: hit.boxes };
    setWord({ word: hit.word, context: hit.context, source: languageOf(hit.context, gs), selection, pos });
  };

  /** Alt+double-click: the word under the pointer, marked on the page, with its translation below it */
  const openWord = async (wrap: HTMLElement, x: number, y: number) => {
    const p = glyphsOf(Number(wrap.dataset.page));
    if (!p) return;
    const gs = await p;
    const hit = wordAt(gs, x, y);
    closeLookup();
    if (hit && wrap.isConnected) showWord(wrap, hit, gs);
  };

  /** Dragging over the text selects it (whole words); on release its translation opens, or the box to ask about it. */
  const drag = useRef<{ wrap: HTMLElement; startX: number; startY: number; glyphs: Glyph[] | null; a: number; moved: boolean; sel: TextSelection | null } | null>(null);
  /** The click that ends a drag mustn't close the popup the drag opened */
  const skipClick = useRef(false);

  const pagePoint = (wrap: HTMLElement, clientX: number, clientY: number) => {
    const rect = wrap.getBoundingClientRect();
    const k = Number(wrap.dataset.scale);
    const cx = Math.min(Math.max(clientX, rect.left), rect.right);
    const cy = Math.min(Math.max(clientY, rect.top), rect.bottom);
    return [(cx - rect.left) / k, (cy - rect.top) / k] as const;
  };

  const onMouseDown = (e: React.MouseEvent) => {
    if ((!translate && !ask) || e.button !== 0 || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if ((e.target as HTMLElement).closest('.pdf-link')) return;
    const wrap = (e.target as HTMLElement).closest<HTMLElement>('.pdf-page-wrap');
    const p = wrap && glyphsOf(Number(wrap.dataset.page));
    if (!wrap || !p) return;
    e.preventDefault(); // no browser text selection or focus change while dragging
    const d = { wrap, startX: e.clientX, startY: e.clientY, glyphs: null as Glyph[] | null, a: -1, moved: false, sel: null as TextSelection | null };
    drag.current = d;
    const [x, y] = pagePoint(wrap, e.clientX, e.clientY);
    void p.then((gs) => {
      d.glyphs = gs;
      d.a = glyphNear(gs, x, y);
    });

    const onMove = (ev: MouseEvent) => {
      if (!d.moved && Math.hypot(ev.clientX - d.startX, ev.clientY - d.startY) < 5) return;
      if (!d.moved) {
        d.moved = true;
        closeLookup();
        setCite(null);
      }
      if (!d.glyphs || d.a < 0 || !d.wrap.isConnected) return;
      const [px, py] = pagePoint(d.wrap, ev.clientX, ev.clientY);
      d.sel = selectRange(d.glyphs, d.a, glyphNear(d.glyphs, px, py));
      if (d.sel) markBoxes(d.wrap, d.sel.boxes);
    };
    const cleanup = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      if (dragCleanup.current === cleanup) dragCleanup.current = null;
      drag.current = null;
    };
    const onUp = () => {
      cleanup();
      if (!d.moved) return;
      skipClick.current = true;
      window.setTimeout(() => (skipClick.current = false), 0);
      const sel = d.sel;
      if (!sel || !d.glyphs || !d.wrap.isConnected) return closeLookup();
      const one = sel.text.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '');
      if (translate && WORD_RE.test(one)) {
        // One word: the word popup, with its sentence for the AI
        return showWord(d.wrap, { word: one.replace(/['’]s$/i, ''), boxes: sel.boxes, context: sentenceAround(d.glyphs, sel.start, sel.end) }, d.glyphs);
      }
      const plain = !translate || !/\p{L}{2}/u.test(sel.text);
      if (!sel.text.trim() || (plain && !ask)) return closeLookup();
      const pos = markAndPlace(d.wrap, sel.boxes);
      if (!pos) return;
      const sentence = WORD_RE.test(one) ? sentenceAround(d.glyphs, sel.start, sel.end) : undefined;
      setPassage({ source: languageOf(sel.text, d.glyphs), selection: { text: sel.text, page: Number(d.wrap.dataset.page), sentence, boxes: sel.boxes }, pos, plain });
    };
    dragCleanup.current?.();
    dragCleanup.current = cleanup;
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const onClick = (e: React.MouseEvent) => {
    if (skipClick.current) {
      skipClick.current = false;
      return;
    }
    if (word || passage) closeLookup();
    const el = (e.target as HTMLElement).closest<HTMLElement>('.pdf-link[data-dest]');
    if (!el?.dataset.dest) return;
    e.preventDefault();
    clearTimeout(openTimer.current);
    void goToDest(JSON.parse(el.dataset.dest));
  };

  useEffect(() => () => {
    clearTimeout(openTimer.current);
    clearTimeout(closeTimer.current);
  }, []);

  const onDoubleClick = (e: React.MouseEvent) => {
    // A double-click on a link already followed it with the first click
    if ((e.target as HTMLElement).closest('.pdf-link')) return;
    const wrap = (e.target as HTMLElement).closest<HTMLElement>('.pdf-page-wrap');
    if (!wrap) return;
    const rect = wrap.getBoundingClientRect();
    const k = Number(wrap.dataset.scale);
    const [x, y] = [(e.clientX - rect.left) / k, (e.clientY - rect.top) / k];
    window.getSelection()?.removeAllRanges();
    if (e.altKey && translate) void openWord(wrap, x, y);
    else onInverseRef.current?.(Number(wrap.dataset.page), x, y);
  };

  useEffect(() => {
    const sc = scroller.current;
    if (!sc) return;
    let t: number | undefined;
    let lastWidth = sc.clientWidth;
    const ro = new ResizeObserver(() => {
      // Moving the split shifts the pages by fractions of a pixel even when no re-render is due.
      if (pagesHost.current) snapToPixels(pagesHost.current);
      // Hidden (only the TeX side shown): keep the pages as they are until it's back.
      if (sc.clientWidth <= 32) return;
      if (!needsRender.current && Math.abs(sc.clientWidth - lastWidth) < 4) return;
      lastWidth = sc.clientWidth;
      clearTimeout(t);
      t = window.setTimeout(() => render(), 150);
    });
    ro.observe(sc);
    return () => {
      clearTimeout(t);
      ro.disconnect();
    };
  }, [render]);

  return (
    <div className="pdf-viewer" ref={viewer}>
      <div className="pdf-toolbar">
        {lead}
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
        {url && (
          <button className={`pane-btn icon-only${finding ? ' on' : ''}`} onClick={() => (finding ? closeFind() : openFind())} title={keys('Search in the PDF (Ctrl+F after clicking the PDF)')} aria-label="Search in the PDF">
            <Icon name="search" size={15} />
          </button>
        )}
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
      {finding && url && (
        <div className="pdf-find-bar">
          <input
            ref={findInput}
            value={query}
            placeholder="Search in the PDF"
            aria-label="Search in the PDF"
            spellCheck={false}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') step(e.shiftKey ? -1 : 1);
              if (e.key === 'Escape') closeFind();
            }}
          />
          <span className="muted">{!query.trim() ? '' : hits.length ? `${hit + 1} of ${hits.length}${hits.length >= MAX_HITS ? '+' : ''}` : 'Not found'}</span>
          <button className="icon-btn" onClick={() => step(-1)} disabled={!hits.length} title="Previous (Shift+Enter)">
            <Icon name="chevron" size={13} className="up" />
          </button>
          <button className="icon-btn" onClick={() => step(1)} disabled={!hits.length} title="Next (Enter)">
            <Icon name="chevron" size={13} className="down" />
          </button>
          <button className="icon-btn" onClick={closeFind} title="Close (Esc)">
            <Icon name="x" size={14} />
          </button>
        </div>
      )}
      <div className="pdf-scroll" ref={scroller}>
        {!url && <div className="placeholder">No PDF yet. Press {keys('Ctrl+S')} to compile.</div>}
        {error && <div className="placeholder error">Couldn't load the PDF: {error}</div>}
        <div
          ref={pagesHost}
          onMouseDown={onMouseDown}
          onDoubleClick={onDoubleClick}
          onMouseOver={onMouseOver}
          onMouseOut={onMouseOut}
          onClick={onClick}
        />
        {word && (
          <WordPopup word={word.word} context={word.context} source={word.source} pos={word.pos} ask={popupAsk} selection={word.selection} onClose={closeLookup} />
        )}
        {passage && !passage.plain && (
          <PassagePopup text={passage.selection.text} source={passage.source} pos={passage.pos} ask={popupAsk} selection={passage.selection} onClose={closeLookup} />
        )}
        {passage?.plain && popupAsk && <SelectionPopup ask={popupAsk} selection={passage.selection} pos={passage.pos} onClose={closeLookup} />}
        {cite && lookupCite && (
          <CitePopup
            links={cite.links}
            index={cite.index}
            pos={cite.pos}
            onIndex={(index) => setCite((c) => (c ? { ...c, index } : c))}
            lookup={lookupCite}
            onClose={() => setCite(null)}
            onPointerInside={(inside) => (inside ? clearTimeout(closeTimer.current) : scheduleClose())}
            onShowInReferences={(key) => {
              setCite(null);
              void goToDest(`cite.${key}`);
            }}
            onShowInBib={
              onShowInBib &&
              ((entry) => {
                setCite(null);
                onShowInBib(entry);
              })
            }
          />
        )}
      </div>
    </div>
  );
});
