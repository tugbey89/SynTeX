import { stat, readFile } from 'node:fs/promises';
import { relative, sep } from 'node:path';
import { gunzipSync } from 'node:zlib';

/**
 * SyncTeX (.synctex.gz) ayrıştırıcısı: PDF konumu ↔ kaynak satırı.
 *
 * Kayıtlar TeX "scaled point" (sp) biriminde, sayfanın sol üst köşesine göredir; y taban çizgisidir.
 * PDF noktasına (bp) çevirme: bp = sp / 65536 × 72 / 72.27.
 */

const SP_PER_BP = (65536 * 72.27) / 72;

type Kind = 'vbox' | 'hbox' | 'void' | 'node';

interface Rec {
  kind: Kind;
  tag: number;
  line: number;
  x: number;
  y: number;
  w: number;
  h: number;
  d: number;
  /** Bu kaydı içeren kutunun dizinindeki yeri (-1: sayfa) */
  parent: number;
}

interface Page {
  recs: Rec[];
}

export interface SyncData {
  /** etiket → proje içindeki göreli yol (proje dışı ve paket dosyaları yok) */
  inputs: Map<number, string>;
  pages: Map<number, Page>;
}

export interface Box {
  page: number;
  /** PDF noktası, sayfanın sol üst köşesine göre */
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Proje içinde, gizli olmayan (ör. .syntex/build/main.bbl değil) bir dosya mı? */
const isProjectFile = (rel: string) => !!rel && !rel.startsWith('..') && !rel.startsWith('/') && !rel.split('/').some((p) => p.startsWith('.'));

const REC_RE = /^([[(hvkg$xr])(\d+),(-?\d+):(-?\d+),(-?\d+)(?::(-?\d+)(?:,(-?\d+),(-?\d+))?)?/;

export function parseSynctex(text: string, projectDir: string): SyncData {
  const inputs = new Map<number, string>();
  const pages = new Map<number, Page>();
  let page: Page | null = null;
  const stack: number[] = [];
  let unit = 1;
  let inContent = false;

  for (const raw of text.split('\n')) {
    const line = raw.trimEnd();
    if (!inContent) {
      if (line.startsWith('Input:')) {
        const m = /^Input:(\d+):(.*)$/.exec(line);
        if (m && m[2]) {
          const rel = relative(projectDir, m[2]).split(sep).join('/');
          if (isProjectFile(rel)) inputs.set(Number(m[1]), rel);
        }
      } else if (line.startsWith('Unit:')) unit = Number(line.slice(5)) || 1;
      else if (line === 'Content:') inContent = true;
      continue;
    }
    if (line.startsWith('Input:')) {
      // İçerik sırasında da yeni girdi tanımlanabilir
      const m = /^Input:(\d+):(.*)$/.exec(line);
      if (m && m[2]) {
        const rel = relative(projectDir, m[2]).split(sep).join('/');
        if (isProjectFile(rel)) inputs.set(Number(m[1]), rel);
      }
      continue;
    }
    const c = line[0];
    if (c === '{') {
      page = { recs: [] };
      pages.set(Number(line.slice(1)), page);
      stack.length = 0;
      continue;
    }
    if (c === '}') {
      page = null;
      continue;
    }
    if (line === 'Postamble:') break;
    if (!page) continue;
    if (c === ']' || c === ')') {
      stack.pop();
      continue;
    }
    const m = REC_RE.exec(line);
    if (!m) continue;
    const kind: Kind = c === '[' ? 'vbox' : c === '(' ? 'hbox' : c === 'h' || c === 'v' ? 'void' : 'node';
    const rec: Rec = {
      kind,
      tag: Number(m[2]),
      line: Number(m[3]),
      x: Number(m[4]) * unit,
      y: Number(m[5]) * unit,
      w: m[6] ? Number(m[6]) * unit : 0,
      h: m[7] ? Number(m[7]) * unit : 0,
      d: m[8] ? Number(m[8]) * unit : 0,
      parent: stack.length ? stack[stack.length - 1] : -1,
    };
    page.recs.push(rec);
    if (c === '[' || c === '(') stack.push(page.recs.length - 1);
  }
  return { inputs, pages };
}

// --- Önbellek ----------------------------------------------------------------------

const cache = new Map<string, { mtime: number; data: SyncData }>();

export async function loadSynctex(file: string, projectDir: string): Promise<SyncData | null> {
  let mtime: number;
  try {
    mtime = (await stat(file)).mtimeMs;
  } catch {
    return null;
  }
  const hit = cache.get(file);
  if (hit && hit.mtime === mtime) return hit.data;
  const text = gunzipSync(await readFile(file)).toString('utf8');
  const data = parseSynctex(text, projectDir);
  cache.set(file, { mtime, data });
  return data;
}

// --- PDF → kaynak --------------------------------------------------------------------

export function inverseSearch(data: SyncData, pageNo: number, xBp: number, yBp: number): { file: string; line: number } | null {
  const page = data.pages.get(pageNo);
  if (!page) return null;
  const px = xBp * SP_PER_BP;
  const py = yBp * SP_PER_BP;
  const recs = page.recs;
  const valid = (r: Rec) => data.inputs.has(r.tag) && r.line > 0;

  // 1) Noktayı içeren en küçük yatay kutu (bir metin satırı)
  let best = -1;
  let bestArea = Infinity;
  recs.forEach((r, i) => {
    if (r.kind !== 'hbox' || r.w <= 0) return;
    if (px < r.x || px > r.x + r.w || py < r.y - r.h || py > r.y + r.d) return;
    const area = r.w * (r.h + r.d);
    if (area < bestArea) {
      bestArea = area;
      best = i;
    }
  });

  const pick = (candidates: number[]) => {
    // Tıklanan noktanın solundaki en yakın düğüm (kelime aralığı, kern, formül)
    let chosen = -1;
    let dist = Infinity;
    for (const i of candidates) {
      const r = recs[i];
      if (!valid(r)) continue;
      const dx = px >= r.x ? px - r.x : (r.x - px) * 3; // soldakiler tercih edilir
      const dy = Math.abs(py - r.y);
      const dd = dx + dy * 4;
      if (dd < dist) {
        dist = dd;
        chosen = i;
      }
    }
    return chosen;
  };

  if (best >= 0) {
    const inside: number[] = [];
    const isInside = (i: number) => {
      for (let p = recs[i].parent; p >= 0; p = recs[p].parent) if (p === best) return true;
      return false;
    };
    recs.forEach((_, i) => isInside(i) && inside.push(i));
    const chosen = pick(inside);
    if (chosen >= 0) return { file: data.inputs.get(recs[chosen].tag)!, line: recs[chosen].line };
    if (valid(recs[best])) return { file: data.inputs.get(recs[best].tag)!, line: recs[best].line };
  }

  // 2) Kutu yoksa (kenar boşluğu, satır arası): sayfadaki en yakın kayıt
  let chosen = -1;
  let dist = Infinity;
  recs.forEach((r, i) => {
    if (!valid(r) || r.kind === 'vbox') return;
    const right = r.x + Math.max(r.w, 0);
    const dx = px < r.x ? r.x - px : px > right ? px - right : 0;
    const top = r.y - r.h;
    const bottom = r.y + r.d;
    const dy = py < top ? top - py : py > bottom ? py - bottom : 0;
    const dd = Math.hypot(dx, dy * 2);
    if (dd < dist) {
      dist = dd;
      chosen = i;
    }
  });
  return chosen >= 0 ? { file: data.inputs.get(recs[chosen].tag)!, line: recs[chosen].line } : null;
}

// --- Kaynak → PDF --------------------------------------------------------------------

export function forwardSearch(data: SyncData, file: string, line: number): Box[] {
  const tags = new Set([...data.inputs].filter(([, f]) => f === file).map(([t]) => t));
  if (!tags.size) return [];

  // Bu dosyadaki tüm satır numaraları; tam eşleşme yoksa sonraki (yoksa önceki) en yakın satır
  const lines = new Set<number>();
  for (const p of data.pages.values()) for (const r of p.recs) if (tags.has(r.tag) && r.line > 0) lines.add(r.line);
  if (!lines.size) return [];
  let target = line;
  if (!lines.has(line)) {
    const sorted = [...lines].sort((a, b) => a - b);
    target = sorted.find((l) => l > line) ?? sorted[sorted.length - 1];
  }

  const pageNos = [...data.pages.keys()].sort((a, b) => a - b);
  for (const pageNo of pageNos) {
    const recs = data.pages.get(pageNo)!.recs;
    const hits = recs.map((r, i) => [r, i] as const).filter(([r]) => tags.has(r.tag) && r.line === target);
    if (!hits.length) continue;

    // Her eşleşmenin içinde bulunduğu metin satırı kutusunu vurgula
    const boxes = new Map<number, Box>();
    for (const [r, i] of hits) {
      let boxIdx = r.kind === 'hbox' && r.w > 0 ? i : -1;
      for (let p = r.parent; boxIdx < 0 && p >= 0; p = recs[p].parent) {
        if (recs[p].kind === 'hbox' && recs[p].w > 0) boxIdx = p;
      }
      if (boxIdx >= 0) {
        const b = recs[boxIdx];
        boxes.set(boxIdx, toBox(pageNo, b.x, b.y - b.h, b.w, b.h + b.d));
      } else {
        const h = 10 * SP_PER_BP;
        boxes.set(-1 - i, toBox(pageNo, r.x, r.y - h, Math.max(r.w, 20 * SP_PER_BP), h + 3 * SP_PER_BP));
      }
    }
    // İç içe kutularda dıştakini bırak, aynı satırdakileri birleştir
    return mergeBoxes([...boxes.values()]);
  }
  return [];
}

function toBox(page: number, x: number, y: number, w: number, h: number): Box {
  const r = (n: number) => Math.round((n / SP_PER_BP) * 100) / 100;
  return { page, x: r(x), y: r(y), w: r(w), h: Math.max(r(h), 4) };
}

function mergeBoxes(boxes: Box[]): Box[] {
  const sorted = boxes.sort((a, b) => a.y - b.y || a.x - b.x);
  const out: Box[] = [];
  for (const b of sorted) {
    const last = out.at(-1);
    if (last && Math.abs(last.y - b.y) < 2 && Math.abs(last.h - b.h) < 4) {
      const x1 = Math.min(last.x, b.x);
      const x2 = Math.max(last.x + last.w, b.x + b.w);
      last.x = x1;
      last.w = x2 - x1;
    } else out.push({ ...b });
  }
  return out;
}
