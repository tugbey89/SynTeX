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

function safePdfUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return u.protocol === 'http:' || u.protocol === 'https:' || u.protocol === 'mailto:' ? u.href : null;
  } catch {
    return null;
  }
}

export async function addLinkLayer(wrap: HTMLElement, page: PDFPageProxy, viewport: PageViewport) {
  const annots = ((await page.getAnnotations({ intent: 'display' })) as LinkAnnotation[]).filter(
    (a) => a.subtype === 'Link' && (a.dest || safePdfUrl(a.url)),
  );
  if (!annots.length) return;
  const hasCites = annots.some((a) => typeof a.dest === 'string' && a.dest.startsWith('cite.'));
  const items = hasCites
    ? ((await page.getTextContent()).items as TextItem[]).filter((t) => typeof t.str === 'string' && t.str)
    : [];

  let group = 0;
  let prev: { rect: number[]; pdfRect: Rect; cite: boolean; num: NumberRun | null } | null = null;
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
    const url = safePdfUrl(a.url);
    if (url) {
      el.href = url;
      el.target = '_blank';
      el.rel = 'noreferrer';
      el.title = url;
    } else if (a.dest) {
      el.dataset.dest = JSON.stringify(a.dest);
      // no "double-click to jump to the source" tooltip from the page over a link
      el.title = '';
    } else {
      continue;
    }
    const cite = typeof a.dest === 'string' && a.dest.startsWith('cite.');
    let num: NumberRun | null = null;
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
      const text = textIn(items, a.rect).replace(/^[[(,;\s]+|[\]),;\s]+$/g, '');
      // The character positions are estimates, so "6" can come out as "h6" with a letter of the
      // word before. A numbered citation is the run of digits the link covers best.
      if (/\d/.test(text) && (text.match(/\p{L}/gu)?.length ?? 0) <= 4) num = numberIn(items, a.rect);
      el.dataset.label = num?.label ?? text;
      // "[1–4]" links only 1 and 4: mark the range so the popup can list 2 and 3 as well
      const range =
        near && prev
          ? prev.num && num
            ? /^\s*[–—-]\s*$/.test(textBetween(items, prev.num, num))
            : /[–—-]/.test(textIn(items, [prev.pdfRect[2], a.rect[1], a.rect[0], a.rect[3]]))
          : false;
      if (range) el.dataset.rangeFromPrev = '1';
    }
    prev = { rect: [left, top, left + w, top + h], pdfRect: a.rect, cite, num };
    wrap.appendChild(el);
  }
}

type Rect = [number, number, number, number];

let measureCtx: CanvasRenderingContext2D | null = null;
const spanCache = new WeakMap<TextItem, { c: string; x1: number; x2: number }[]>();

/**
 * Where each character of a text item lies. pdf.js gives a whole line as one item with only its
 * total width, so the characters' widths are measured in a similar serif font and scaled to fit.
 */
function charSpans(t: TextItem): { c: string; x1: number; x2: number }[] {
  const cached = spanCache.get(t);
  if (cached) return cached;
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
  const out = chars.map((c, i) => {
    const x1 = x;
    x += widths[i] * k;
    return { c, x1, x2: x };
  });
  spanCache.set(t, out);
  return out;
}

/**
 * Whether a text baseline at y belongs to the line of a link box from ry1 to ry2. The box reaches
 * up to the line above, whose baseline can fall inside it, so only its lower part counts.
 */
function onLine(y: number, ry1: number, ry2: number): boolean {
  return y >= ry1 - 1 && y <= ry1 + (ry2 - ry1) * 0.6;
}

/** A run of digits in the page's text: which item, which characters [start, end). */
interface NumberRun {
  label: string;
  item: number;
  start: number;
  end: number;
}

/** The run of digits that overlaps rect (PDF coordinates) the most, on the rect's line. */
function numberIn(items: TextItem[], rect: Rect): NumberRun | null {
  const [rx1, ry1, rx2, ry2] = [
    Math.min(rect[0], rect[2]), Math.min(rect[1], rect[3]), Math.max(rect[0], rect[2]), Math.max(rect[1], rect[3]),
  ];
  let best: (NumberRun & { overlap: number; dist: number }) | null = null;
  for (let item = 0; item < items.length; item++) {
    const t = items[item];
    const y = t.transform[5];
    const x = t.transform[4];
    if (!onLine(y, ry1, ry2) || x > rx2 || x + t.width < rx1) continue;
    const spans = charSpans(t);
    for (let i = 0; i < spans.length; i++) {
      if (!/\d/.test(spans[i].c)) continue;
      let j = i;
      while (j + 1 < spans.length && /\d/.test(spans[j + 1].c)) j++;
      const x1 = spans[i].x1;
      const x2 = spans[j].x2;
      const overlap = Math.min(x2, rx2) - Math.max(x1, rx1);
      const dist = Math.abs((x1 + x2) / 2 - (rx1 + rx2) / 2);
      if (overlap > 0 && (!best || overlap > best.overlap + 0.01 || (overlap > best.overlap - 0.01 && dist < best.dist))) {
        best = { label: spans.slice(i, j + 1).map((s) => s.c).join(''), item, start: i, end: j + 1, overlap, dist };
      }
      i = j;
    }
  }
  if (!best) return null;
  const { label, item, start, end } = best;
  return { label, item, start, end };
}

/** The text from the end of run a to the start of run b, if b follows a closely. */
function textBetween(items: TextItem[], a: NumberRun, b: NumberRun): string {
  const chars = (i: number) => [...items[i].str];
  if (a.item === b.item) return b.start >= a.end ? chars(a.item).slice(a.end, b.start).join('') : '';
  if (b.item < a.item || b.item - a.item > 2) return '';
  let out = chars(a.item).slice(a.end).join('');
  for (let i = a.item + 1; i < b.item; i++) out += items[i].str;
  return out + chars(b.item).slice(0, b.start).join('');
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
    if (!onLine(y, ry1, ry2) || x > rx2 || x + t.width < rx1) continue;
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
  const rows: { key: string; page: number; column: number; top: number }[] = [];
  const midOf = new Map<number, Promise<number>>();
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
    const index = await page;
    // In a two-column bibliography the right column follows the left one
    let mid = midOf.get(index);
    if (!mid) {
      mid = doc.getPage(index + 1).then((p) => (p.view[0] + p.view[2]) / 2);
      midOf.set(index, mid);
    }
    const x = typeof dest[2] === 'number' ? dest[2] : 0;
    rows.push({
      key: name.slice(5),
      page: index,
      column: x > (await mid) ? 1 : 0,
      top: typeof dest[3] === 'number' ? dest[3] : 0,
    });
  }
  rows.sort((a, b) => a.page - b.page || a.column - b.column || b.top - a.top);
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
