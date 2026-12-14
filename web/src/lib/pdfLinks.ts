import type { PDFDocumentProxy, PDFPageProxy, PageViewport } from 'pdfjs-dist';

/**
 * The PDF's own links (hyperref) as transparent boxes over the page canvas. Citation links
 * (destination "cite.<key>") also carry their key, the text they cover ("14") and a group id:
 * the links of one bracket, such as [4,14], form one group so the popup can page through them.
 */

interface LinkAnnotation {
  subtype: string;
  rect: [number, number, number, number];
  dest?: string | unknown[] | null;
  url?: string;
  unsafeUrl?: string;
}

interface TextItem {
  str: string;
  transform: number[];
  width: number;
  height: number;
}

export async function addLinkLayer(wrap: HTMLElement, page: PDFPageProxy, viewport: PageViewport) {
  const annots = ((await page.getAnnotations({ intent: 'display' })) as LinkAnnotation[]).filter(
    (a) => a.subtype === 'Link' && (a.dest || a.url || a.unsafeUrl),
  );
  if (!annots.length) return;
  const hasCites = annots.some((a) => typeof a.dest === 'string' && a.dest.startsWith('cite.'));
  const items = hasCites
    ? ((await page.getTextContent()).items as TextItem[]).filter((t) => typeof t.str === 'string' && t.str)
    : [];

  let group = 0;
  let prev: { rect: number[]; pdfRect: Rect; cite: boolean } | null = null;
  for (const a of annots) {
    const [x1, y1] = viewport.convertToViewportPoint(a.rect[0], a.rect[1]) as number[];
    const [x2, y2] = viewport.convertToViewportPoint(a.rect[2], a.rect[3]) as number[];
    const left = Math.min(x1, x2);
    const top = Math.min(y1, y2);
    const w = Math.abs(x2 - x1);
    const h = Math.abs(y2 - y1);
    const el = document.createElement('a');
    el.className = 'pdf-link';
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
    el.style.width = `${w}px`;
    el.style.height = `${h}px`;
    const url = a.url ?? a.unsafeUrl;
    if (url) {
      el.href = url;
      el.target = '_blank';
      el.rel = 'noreferrer';
      el.title = url;
    } else {
      el.dataset.dest = JSON.stringify(a.dest);
      // no "double-click to jump to the source" tooltip from the page over a link
      el.title = '';
    }
    const cite = typeof a.dest === 'string' && a.dest.startsWith('cite.');
    if (cite) {
      // Same bracket: the previous link was a citation on the same line, close by.
      const near =
        prev?.cite &&
        Math.abs(prev.rect[1] - top) < h / 2 &&
        left - prev.rect[2] < Math.max(h * 1.2, 4) &&
        left - prev.rect[2] > -1;
      if (!near) group++;
      el.dataset.cite = (a.dest as string).slice(5);
      el.dataset.group = `${wrap.dataset.page}-${group}`;
      el.dataset.label = textIn(items, a.rect).replace(/^[[(,;\s]+|[\]),;\s]+$/g, '');
      // "[1–4]" links only 1 and 4: mark the range so the popup can list 2 and 3 as well
      if (near && prev && /[–—-]/.test(textIn(items, [prev.pdfRect[2], a.rect[1], a.rect[0], a.rect[3]]))) {
        el.dataset.rangeFromPrev = '1';
      }
    }
    prev = { rect: [left, top, left + w, top + h], pdfRect: a.rect, cite };
    wrap.appendChild(el);
  }
}

type Rect = [number, number, number, number];

let measureCtx: CanvasRenderingContext2D | null = null;

/**
 * Where each character of a text item lies. pdf.js gives a whole line as one item with only its
 * total width, so the characters' widths are measured in a similar serif font and scaled to fit.
 */
function charSpans(t: TextItem): { c: string; x1: number; x2: number }[] {
  measureCtx ??= document.createElement('canvas').getContext('2d');
  const chars = [...t.str];
  const size = Math.hypot(t.transform[0], t.transform[1]) || 10;
  let widths = chars.map(() => 1);
  if (measureCtx) {
    measureCtx.font = `${size}px "Latin Modern Roman", "CMU Serif", "Times New Roman", serif`;
    widths = chars.map((c) => measureCtx!.measureText(c).width);
  }
  const natural = widths.reduce((a, b) => a + b, 0) || 1;
  const k = t.width / natural;
  let x = t.transform[4];
  return chars.map((c, i) => {
    const x1 = x;
    x += widths[i] * k;
    return { c, x1, x2: x };
  });
}

/** The page's characters whose middle falls inside rect (PDF coordinates). */
function textIn(items: TextItem[], rect: Rect): string {
  const [rx1, ry1, rx2, ry2] = [
    Math.min(rect[0], rect[2]), Math.min(rect[1], rect[3]), Math.max(rect[0], rect[2]), Math.max(rect[1], rect[3]),
  ];
  let out = '';
  for (const t of items) {
    const x = t.transform[4];
    const y = t.transform[5];
    if (y < ry1 - 1 || y > ry2 + 1 || x > rx2 || x + t.width < rx1) continue;
    for (const ch of charSpans(t)) {
      const mid = (ch.x1 + ch.x2) / 2;
      if (mid >= rx1 && mid <= rx2) out += ch.c;
    }
  }
  return out.trim();
}

/**
 * The citation keys in the order of the bibliography (by where their destinations are), which
 * for numbered styles is the order of the numbers.
 */
export async function bibliographyOrder(doc: PDFDocumentProxy): Promise<string[]> {
  const dests = await doc.getDestinations();
  const pageOf = new Map<string, Promise<number>>();
  const rows: { key: string; page: number; top: number }[] = [];
  for (const [name, dest] of dests) {
    if (!name.startsWith('cite.') || !Array.isArray(dest)) continue;
    const ref = dest[0];
    let page: Promise<number>;
    if (typeof ref === 'number') page = Promise.resolve(ref);
    else {
      const id = JSON.stringify(ref);
      page = pageOf.get(id) ?? doc.getPageIndex(ref);
      pageOf.set(id, page);
    }
    rows.push({ key: name.slice(5), page: await page, top: typeof dest[3] === 'number' ? dest[3] : 0 });
  }
  rows.sort((a, b) => a.page - b.page || b.top - a.top);
  return rows.map((r) => r.key);
}

/** Where a link destination points: page number and the y of its top in PDF points from the page top. */
export async function resolveDest(
  doc: PDFDocumentProxy,
  dest: string | unknown[],
): Promise<{ page: number; x: number; y: number } | null> {
  const explicit = typeof dest === 'string' ? await doc.getDestination(dest) : dest;
  if (!Array.isArray(explicit) || !explicit.length) return null;
  const ref = explicit[0];
  const index =
    typeof ref === 'number' ? ref : await doc.getPageIndex(ref as Parameters<PDFDocumentProxy['getPageIndex']>[0]);
  const page = await doc.getPage(index + 1);
  const [, , , pageTop] = page.view;
  const kind = (explicit[1] as { name?: string } | undefined)?.name;
  // XYZ left top zoom; FitH/FitBH top; others: the top of the page
  let x = 0;
  let top: number | null = null;
  if (kind === 'XYZ') {
    x = typeof explicit[2] === 'number' ? explicit[2] : 0;
    top = typeof explicit[3] === 'number' ? explicit[3] : null;
  } else if (kind === 'FitH' || kind === 'FitBH') {
    top = typeof explicit[2] === 'number' ? explicit[2] : null;
  }
  return { page: index + 1, x: x - page.view[0], y: top === null ? 0 : pageTop - top };
}
