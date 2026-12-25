export type DiffOp = { op: 'eq' | 'del' | 'ins'; text: string };

/** Splits into words, LaTeX commands, whitespace or single characters. */
export function tokenize(s: string): string[] {
  return s.match(/\s+|\\[a-zA-Z@]+|[\p{L}\p{N}_'-]+|[^\s]/gu) ?? [];
}

/** Above this many differing items Myers falls back to patience unique-anchor partitioning. */
const MAX_D = 1000;

/**
 * Matching items of two sequences (Myers' O(ND) algorithm with patience unique-anchor fallback
 * when divergence exceeds MAX_D), as pairs [indexInA, indexInB] in increasing order.
 */
export function matchSequences<T>(a: readonly T[], b: readonly T[]): [number, number][] {
  return matchRange(a, 0, a.length, b, 0, b.length, 0);
}

function matchRange<T>(a: readonly T[], a0: number, a1: number, b: readonly T[], b0: number, b1: number, depth: number): [number, number][] {
  let pre = 0;
  const maxPre = Math.min(a1 - a0, b1 - b0);
  while (pre < maxPre && a[a0 + pre] === b[b0 + pre]) pre++;
  let suf = 0;
  const maxSuf = Math.min(a1 - a0 - pre, b1 - b0 - pre);
  while (suf < maxSuf && a[a1 - 1 - suf] === b[b1 - 1 - suf]) suf++;

  const out: [number, number][] = [];
  for (let i = 0; i < pre; i++) out.push([a0 + i, b0 + i]);

  const na0 = a0 + pre;
  const na1 = a1 - suf;
  const nb0 = b0 + pre;
  const nb1 = b1 - suf;
  const n = na1 - na0;
  const m = nb1 - nb0;

  if (n > 0 && m > 0) {
    const mid = myers(a, na0, n, b, nb0, m);
    if (mid !== null) {
      for (const [i, j] of mid) out.push([na0 + i, nb0 + j]);
    } else if (depth < 4) {
      // Fallback: anchor on unique matching items (patience-style) and recurse on smaller gaps.
      const anchors = uniqueAnchors(a, na0, na1, b, nb0, nb1);
      if (anchors.length) {
        let pa = na0;
        let pb = nb0;
        for (const [ai, bi] of anchors) {
          if (ai > pa && bi > pb) out.push(...matchRange(a, pa, ai, b, pb, bi, depth + 1));
          out.push([ai, bi]);
          pa = ai + 1;
          pb = bi + 1;
        }
        if (na1 > pa && nb1 > pb) out.push(...matchRange(a, pa, na1, b, pb, nb1, depth + 1));
      }
    }
  }

  for (let k = suf; k > 0; k--) out.push([a1 - k, b1 - k]);
  return out;
}

/** Myers' O(ND) shortest edit script; slices only the active [-d..d] window per step. Returns null if > MAX_D. */
function myers<T>(a: readonly T[], a0: number, n: number, b: readonly T[], b0: number, m: number): [number, number][] | null {
  const max = Math.min(n + m, MAX_D);
  const v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  let found = false;
  outer: for (let d = 0; d <= max; d++) {
    // Store only the active slice [max - d .. max + d] (with 1-cell padding) to cut memory in half.
    const lo = Math.max(0, max - d);
    const hi = Math.min(v.length, max + d + 1);
    trace.push(v.slice(lo, hi));
    for (let k = -d; k <= d; k += 2) {
      const idx = k + max;
      let x = k === -d || (k !== d && v[idx - 1] < v[idx + 1]) ? v[idx + 1] : v[idx - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[a0 + x] === b[b0 + y]) {
        x++;
        y++;
      }
      v[idx] = x;
      if (x >= n && y >= m) {
        found = true;
        break outer;
      }
    }
  }
  if (!found) return null;
  const pairs: [number, number][] = [];
  let x = n;
  let y = m;
  for (let d = trace.length - 1; d >= 0 && (x > 0 || y > 0); d--) {
    const vd = trace[d];
    const base = Math.max(0, max - d);
    const get = (kVal: number) => vd[kVal + max - base];
    const k = x - y;
    let prevK: number;
    if (d === 0) prevK = 0;
    else prevK = k === -d || (k !== d && get(k - 1) < get(k + 1)) ? k + 1 : k - 1;
    const prevX = d === 0 ? 0 : get(prevK);
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      x--;
      y--;
      pairs.push([x, y]);
    }
    x = prevX;
    y = prevY;
  }
  return pairs.reverse();
}

/** Longest increasing subsequence of items that appear exactly once in both slices. */
function uniqueAnchors<T>(a: readonly T[], a0: number, a1: number, b: readonly T[], b0: number, b1: number): [number, number][] {
  const posA = new Map<T, number>();
  for (let i = a0; i < a1; i++) posA.set(a[i], posA.has(a[i]) ? -1 : i);
  const posB = new Map<T, number>();
  for (let j = b0; j < b1; j++) posB.set(b[j], posB.has(b[j]) ? -1 : j);
  const pairs: [number, number][] = [];
  for (let i = a0; i < a1; i++) {
    if (posA.get(a[i]) !== i) continue;
    const j = posB.get(a[i]);
    if (j !== undefined && j >= 0) pairs.push([i, j]);
  }
  if (!pairs.length) return [];
  // Patience LIS on pairs[k][1]
  const tails: number[] = [];
  const prev = new Int32Array(pairs.length).fill(-1);
  for (let k = 0; k < pairs.length; k++) {
    const bj = pairs[k][1];
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pairs[tails[mid]][1] < bj) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prev[k] = tails[lo - 1];
    tails[lo] = k;
  }
  const out: [number, number][] = [];
  for (let cur = tails[tails.length - 1]; cur >= 0; cur = prev[cur]) out.push(pairs[cur]);
  return out.reverse();
}

/** Word-level diff between two texts (Myers O(ND)). */
export function diffWords(a: string, b: string): DiffOp[] {
  const A = tokenize(a);
  const B = tokenize(b);
  const ops: DiffOp[] = [];
  const push = (op: DiffOp['op'], text: string) => {
    if (!text) return;
    const last = ops.at(-1);
    if (last && last.op === op) last.text += text;
    else ops.push({ op, text });
  };
  let i = 0;
  let j = 0;
  for (const [mi, mj] of matchSequences(A, B)) {
    while (i < mi) push('del', A[i++]);
    while (j < mj) push('ins', B[j++]);
    push('eq', A[i++]);
    j++;
  }
  while (i < A.length) push('del', A[i++]);
  while (j < B.length) push('ins', B[j++]);
  return mergeChanges(ops);
}

/**
 * Merges changes separated only by whitespace: instead of "a̶ b̶ c̶ x y z", one deletion
 * plus one insertion block like "a̶b̶c̶ → xyz" is shown, which is much easier to read.
 */
function mergeChanges(ops: DiffOp[]): DiffOp[] {
  const out: DiffOp[] = [];
  let del = '';
  let ins = '';
  let gap: string | null = null;
  const flush = () => {
    if (del) out.push({ op: 'del', text: del });
    if (ins) out.push({ op: 'ins', text: ins });
    del = ins = '';
    if (gap !== null) out.push({ op: 'eq', text: gap });
    gap = null;
  };
  for (const o of ops) {
    if (o.op === 'eq') {
      if ((del || ins) && gap === null && /^\s+$/.test(o.text)) {
        gap = o.text; // joins the block if another change follows
        continue;
      }
      flush();
      out.push({ ...o });
    } else {
      if (gap !== null) {
        del += gap;
        ins += gap;
        gap = null;
      }
      if (o.op === 'del') del += o.text;
      else ins += o.text;
    }
  }
  flush();
  // Merge consecutive equal parts
  return out.reduce<DiffOp[]>((acc, o) => {
    const last = acc.at(-1);
    if (last && last.op === o.op) last.text += o.text;
    else acc.push(o);
    return acc;
  }, []);
}

export type LineOp = { op: 'eq' | 'del' | 'ins'; line: string; a?: number; b?: number };

/** Line-level diff (Myers O(ND)); a and b are 1-based line numbers in the old and new text. */
export function diffLines(a: string, b: string): LineOp[] {
  const A = a.split('\n');
  const B = b.split('\n');
  const out: LineOp[] = [];
  let i = 0;
  let j = 0;
  for (const [mi, mj] of matchSequences(A, B)) {
    while (i < mi) out.push({ op: 'del', line: A[i], a: ++i });
    while (j < mj) out.push({ op: 'ins', line: B[j], b: ++j });
    out.push({ op: 'eq', line: A[i], a: ++i, b: ++j });
  }
  while (i < A.length) out.push({ op: 'del', line: A[i], a: ++i });
  while (j < B.length) out.push({ op: 'ins', line: B[j], b: ++j });
  return out;
}
