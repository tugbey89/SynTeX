import { realpath, stat, readFile } from 'node:fs/promises';
import { relative, sep } from 'node:path';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';

const gunzipAsync = promisify(gunzip);

/**
 * SyncTeX (.synctex.gz) parser: PDF position ↔ source line.
 *
 * Records are in TeX scaled points (sp), relative to the page's top-left corner; y is the baseline.
 * Converting to PDF points (bp): bp = sp / 65536 × 72 / 72.27.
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
  /** Index of the box containing this record (-1: the page) */
  parent: number;
}

interface Page {
  recs: Rec[];
}

export interface SyncData {
  /** tag → path relative to the project (no files outside the project or packages) */
  inputs: Map<number, string>;
  pages: Map<number, Page>;
}

export interface Box {
  page: number;
  /** PDF points, relative to the page's top-left corner */
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Is it a non-hidden file inside the project (e.g. not .syntex/build/main.bbl)? */
const isProjectFile = (rel: string) =>
  !!rel &&
  !rel.startsWith('..') &&
  !rel.startsWith('/') &&
  !/^[A-Za-z]:/.test(rel) && // another drive on Windows: relative() returns an absolute path
  !rel.split('/').some((p) => p.startsWith('.'));

const REC_RE = /^([[(hvkg$xr])(\d+),(-?\d+):(-?\d+),(-?\d+)(?::(-?\d+)(?:,(-?\d+),(-?\d+))?)?/;

/**
 * `projectDir`: the project folder, or several names for it. TeX records the paths it opened,
 * which may be the folder's real path (macOS's /var is /private/var; a symlinked folder) while
 * SynTeX knows it by another; a file counts if it's inside any of them.
 */
export function parseSynctex(text: string, projectDir: string | string[]): SyncData {
  const roots = [...new Set(Array.isArray(projectDir) ? projectDir : [projectDir])];
  const projectPath = (file: string) => {
    for (const root of roots) {
      const rel = relative(root, file).split(sep).join('/');
      if (isProjectFile(rel)) return rel;
    }
    return null;
  };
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
        const rel = m && m[2] ? projectPath(m[2]) : null;
        if (rel) inputs.set(Number(m![1]), rel);
      } else if (line.startsWith('Unit:')) unit = Number(line.slice(5)) || 1;
      else if (line === 'Content:') inContent = true;
      continue;
    }
    if (line.startsWith('Input:')) {
      // New inputs can also be declared in the content section
      const m = /^Input:(\d+):(.*)$/.exec(line);
      const rel = m && m[2] ? projectPath(m[2]) : null;
      if (rel) inputs.set(Number(m![1]), rel);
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

// --- Cache -------------------------------------------------------------------------

/** The most recently used files' data; a long document's can take tens of MB, so only a few are kept. */
const cache = new Map<string, { mtime: number; size: number; data: SyncData }>();
const inflight = new Map<string, Promise<SyncData | null>>();
const CACHE_FILES = 4;

/** null: no SyncTeX file, or an unreadable one (as from a compile that was stopped). */
export async function loadSynctex(file: string, projectDir: string): Promise<SyncData | null> {
  let s: { mtimeMs: number; size: number };
  try {
    s = await stat(file);
  } catch {
    return null;
  }
  const hit = cache.get(file);
  if (hit && hit.mtime === s.mtimeMs && hit.size === s.size) {
    cache.delete(file); // most recently used last
    cache.set(file, hit);
    return hit.data;
  }
  const key = `${file}|${s.mtimeMs}|${s.size}`;
  const pending = inflight.get(key);
  if (pending) return pending;
  const load = (async () => {
    let text: string;
    try {
      // Unzipped off the main thread: a long document's file would hold up the server.
      text = (await gunzipAsync(await readFile(file))).toString('utf8');
    } catch {
      return null;
    }
    const data = parseSynctex(text, [projectDir, await realpath(projectDir).catch(() => projectDir)]);
    cache.delete(file);
    cache.set(file, { mtime: s.mtimeMs, size: s.size, data });
    while (cache.size > CACHE_FILES) cache.delete(cache.keys().next().value!);
    return data;
  })().finally(() => {
    if (inflight.get(key) === load) inflight.delete(key);
  });
  inflight.set(key, load);
  return load;
}

// --- PDF → source --------------------------------------------------------------------

export function inverseSearch(data: SyncData, pageNo: number, xBp: number, yBp: number): { file: string; line: number } | null {
  const page = data.pages.get(pageNo);
  if (!page) return null;
  const px = xBp * SP_PER_BP;
  const py = yBp * SP_PER_BP;
  const recs = page.recs;
  const valid = (r: Rec) => data.inputs.has(r.tag) && r.line > 0;

  // 1) The smallest horizontal box containing the point (a text line)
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
    // The nearest node left of the clicked point (word space, kern, math)
    let chosen = -1;
    let dist = Infinity;
    for (const i of candidates) {
      const r = recs[i];
      if (!valid(r)) continue;
      const dx = px >= r.x ? px - r.x : (r.x - px) * 3; // prefer nodes on the left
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

  // 2) No box (margin, between lines): the nearest record on the page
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

  // All line numbers in this file; without an exact match, the nearest following (else preceding) line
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

    // Highlight the text line box containing each match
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
    // For nested boxes keep the outer one; merge boxes on the same line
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
