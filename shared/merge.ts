// Text differences and three-way merging, used by Google Drive sync on the server and by the
// editor when a file changes on disk while the user is typing. Pure functions, no dependencies.
import { matchSequences, tokenize } from './diff.ts';

export { matchSequences };

/** A change to a text: replace [from, to) of the old text with `insert`. */
export interface TextEdit {
  from: number;
  to: number;
  insert: string;
}

/** Splits into lines that keep their "\n", so joining them gives the text back. */
export function splitLines(text: string): string[] {
  const out = text.match(/[^\n]*\n|[^\n]+$/g);
  return out ?? [];
}

interface Hunk {
  /** Range in a */
  a0: number;
  a1: number;
  /** Range in b */
  b0: number;
  b1: number;
}

function hunks(matches: [number, number][], na: number, nb: number): Hunk[] {
  const out: Hunk[] = [];
  let i = 0;
  let j = 0;
  for (const [mi, mj] of [...matches, [na, nb] as [number, number]]) {
    if (mi > i || mj > j) out.push({ a0: i, a1: mi, b0: j, b1: mj });
    i = mi + 1;
    j = mj + 1;
  }
  return out;
}

/**
 * Small edits that turn `a` into `b`: a line diff, then within each changed block of lines only
 * the characters that differ (common start and end trimmed). Offsets are in UTF-16 code units
 * (JavaScript string indices) of `a`, in increasing order and not overlapping.
 */
export function textEdits(a: string, b: string): TextEdit[] {
  if (a === b) return [];
  const la = splitLines(a);
  const lb = splitLines(b);
  const offA = offsets(la);
  const offB = offsets(lb);
  const edits: TextEdit[] = [];
  for (const h of hunks(matchSequences(la, lb), la.length, lb.length)) {
    let from = offA[h.a0];
    let to = offA[h.a1];
    let ins = b.slice(offB[h.b0], offB[h.b1]);
    let old = a.slice(from, to);
    // Trim what the old and new blocks share at the start and the end.
    let p = 0;
    while (p < old.length && p < ins.length && old[p] === ins[p]) p++;
    let s = 0;
    while (s < old.length - p && s < ins.length - p && old[old.length - 1 - s] === ins[ins.length - 1 - s]) s++;
    // Never split a surrogate pair (an emoji): Docs counts it as two units, but they must stay together.
    while (p > 0 && isLowSurrogate(old.charCodeAt(p))) p--;
    while (s > 0 && isLowSurrogate(old.charCodeAt(old.length - s))) s--;
    from += p;
    to -= s;
    ins = ins.slice(p, ins.length - s);
    old = old.slice(p, old.length - s);
    if (old || ins) edits.push({ from, to, insert: ins });
  }
  return edits;
}

const isLowSurrogate = (c: number) => c >= 0xdc00 && c <= 0xdfff;

function offsets(parts: string[]): number[] {
  const out = [0];
  for (const p of parts) out.push(out[out.length - 1] + p.length);
  return out;
}

/** Applies edits (offsets in the original text, non-overlapping) to a text. */
export function applyEdits(text: string, edits: TextEdit[]): string {
  let out = text;
  for (const e of [...edits].sort((x, y) => y.from - x.from)) out = out.slice(0, e.from) + e.insert + out.slice(e.to);
  return out;
}

export interface MergeResult {
  text: string;
  /** Places where both sides changed the same text differently; the local side was kept there. */
  conflicts: number;
}

/**
 * Three-way merge: applies the changes from `base` to `remote` onto `local`. Lines changed on
 * only one side are taken from that side; when both sides changed the same lines, the change is
 * retried word by word, and if they still overlap the local text is kept and counted as a conflict.
 */
export function merge3(base: string, local: string, remote: string): MergeResult {
  if (local === remote) return { text: local, conflicts: 0 };
  if (base === local) return { text: remote, conflicts: 0 };
  if (base === remote) return { text: local, conflicts: 0 };
  return mergeTokens(splitLines(base), splitLines(local), splitLines(remote), true);
}

function mergeTokens(base: string[], local: string[], remote: string[], refine: boolean): MergeResult {
  // For each base item, the matching item in local / remote (or -1).
  const toL = new Int32Array(base.length + 1).fill(-1);
  const toR = new Int32Array(base.length + 1).fill(-1);
  for (const [i, j] of matchSequences(base, local)) toL[i] = j;
  for (const [i, j] of matchSequences(base, remote)) toR[i] = j;
  toL[base.length] = local.length;
  toR[base.length] = remote.length;

  let out = '';
  let conflicts = 0;
  let b = 0;
  let l = 0;
  let r = 0;
  while (b <= base.length) {
    // Find the next base item kept unchanged on both sides (a stable anchor).
    let nb = b;
    while (nb < base.length && !(toL[nb] >= l && toR[nb] >= r)) nb++;
    const nl = toL[nb];
    const nr = toR[nb];
    const bs = base.slice(b, nb).join('');
    const ls = local.slice(l, nl).join('');
    const rs = remote.slice(r, nr).join('');
    if (ls === bs) out += rs;
    else if (rs === bs || rs === ls) out += ls;
    else if (refine) {
      const sub = mergeTokens(tokenize(bs), tokenize(ls), tokenize(rs), false);
      out += sub.text;
      conflicts += sub.conflicts;
    } else {
      out += ls;
      conflicts++;
    }
    if (nb === base.length) break;
    out += base[nb];
    b = nb + 1;
    l = nl + 1;
    r = nr + 1;
  }
  return { text: out, conflicts };
}
