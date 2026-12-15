import type { PDFPageProxy } from 'pdfjs-dist';
import { layoutGlyphs, type Glyph, type TextRun } from '../../../shared/pdfWords.ts';

interface TextItem {
  str: string;
  transform: number[];
  width: number;
  hasEOL: boolean;
}

let ctx: CanvasRenderingContext2D | null | undefined;

/** Relative widths of the characters in a serif font: close to a paper's own proportions. */
function measure(s: string): number[] {
  ctx ??= document.createElement('canvas').getContext('2d');
  if (!ctx) return [...s].map(() => 1);
  ctx.font = '100px "Times New Roman", "STIX Two Text", serif';
  return [...s].map((ch) => ctx!.measureText(ch).width || 50);
}

/** The page's characters with their boxes, in points at scale 1 (y down from the page's top). */
export async function pageGlyphs(page: PDFPageProxy): Promise<Glyph[]> {
  const viewport = page.getViewport({ scale: 1 });
  const content = await page.getTextContent();
  const runs: TextRun[] = [];
  for (const item of content.items as TextItem[]) {
    if (typeof item.str !== 'string') continue;
    const [a, b, c, d, e, f] = item.transform;
    // Only horizontal text: rotated labels (axis titles) aren't words to look up here
    if (Math.abs(b) > 0.01 * Math.abs(a) || Math.abs(c) > 0.01 * Math.abs(d)) {
      if (item.hasEOL) runs.push({ str: '', x: 0, y: 0, w: 0, h: 0, eol: true });
      continue;
    }
    const [x, y] = viewport.convertToViewportPoint(e, f) as number[];
    runs.push({ str: item.str, x, y, w: item.width, h: Math.hypot(c, d) || Math.abs(a), eol: item.hasEOL });
  }
  return layoutGlyphs(runs, measure);
}
