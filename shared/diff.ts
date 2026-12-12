export type DiffOp = { op: 'eq' | 'del' | 'ins'; text: string };

/** Splits into words, LaTeX commands, whitespace or single characters. */
export function tokenize(s: string): string[] {
  return s.match(/\s+|\\[a-zA-Z@]+|[\p{L}\p{N}_'-]+|[^\s]/gu) ?? [];
}

const MAX_CELLS = 4_000_000;

/** Word-level diff between two texts (LCS). For very long texts, treats everything as changed. */
export function diffWords(a: string, b: string): DiffOp[] {
  const A = tokenize(a);
  const B = tokenize(b);
  let pre = 0;
  while (pre < A.length && pre < B.length && A[pre] === B[pre]) pre++;
  let suf = 0;
  while (suf < A.length - pre && suf < B.length - pre && A[A.length - 1 - suf] === B[B.length - 1 - suf]) suf++;
  const a2 = A.slice(pre, A.length - suf);
  const b2 = B.slice(pre, B.length - suf);

  const ops: DiffOp[] = [];
  const push = (op: DiffOp['op'], text: string) => {
    if (!text) return;
    const last = ops.at(-1);
    if (last && last.op === op) last.text += text;
    else ops.push({ op, text });
  };
  push('eq', A.slice(0, pre).join(''));

  const n = a2.length;
  const m = b2.length;
  if (n * m > MAX_CELLS) {
    push('del', a2.join(''));
    push('ins', b2.join(''));
  } else {
    // dp[i][j] = longest common subsequence of a2[i:] and b2[j:]
    const w = m + 1;
    const dp = new Uint32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i * w + j] = a2[i] === b2[j] ? dp[(i + 1) * w + j + 1] + 1 : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (a2[i] === b2[j]) {
        push('eq', a2[i]);
        i++;
        j++;
      } else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) push('del', a2[i++]);
      else push('ins', b2[j++]);
    }
    while (i < n) push('del', a2[i++]);
    while (j < m) push('ins', b2[j++]);
  }
  push('eq', A.slice(A.length - suf).join(''));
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

/** Line-level diff (LCS over lines); a and b are 1-based line numbers in the old and new text. */
export function diffLines(a: string, b: string): LineOp[] {
  const A = a.split('\n');
  const B = b.split('\n');
  let pre = 0;
  while (pre < A.length && pre < B.length && A[pre] === B[pre]) pre++;
  let suf = 0;
  while (suf < A.length - pre && suf < B.length - pre && A[A.length - 1 - suf] === B[B.length - 1 - suf]) suf++;
  const n = A.length - pre - suf;
  const m = B.length - pre - suf;
  const out: LineOp[] = [];
  for (let i = 0; i < pre; i++) out.push({ op: 'eq', line: A[i], a: i + 1, b: i + 1 });
  if (n * m > MAX_CELLS) {
    for (let i = 0; i < n; i++) out.push({ op: 'del', line: A[pre + i], a: pre + i + 1 });
    for (let j = 0; j < m; j++) out.push({ op: 'ins', line: B[pre + j], b: pre + j + 1 });
  } else {
    const w = m + 1;
    const dp = new Uint32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i * w + j] = A[pre + i] === B[pre + j] ? dp[(i + 1) * w + j + 1] + 1 : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && A[pre + i] === B[pre + j]) {
        out.push({ op: 'eq', line: A[pre + i], a: pre + i + 1, b: pre + j + 1 });
        i++;
        j++;
      } else if (j >= m || (i < n && dp[(i + 1) * w + j] >= dp[i * w + j + 1])) {
        out.push({ op: 'del', line: A[pre + i], a: pre + i + 1 });
        i++;
      } else {
        out.push({ op: 'ins', line: B[pre + j], b: pre + j + 1 });
        j++;
      }
    }
  }
  for (let k = 0; k < suf; k++) {
    const ai = A.length - suf + k;
    const bi = B.length - suf + k;
    out.push({ op: 'eq', line: A[ai], a: ai + 1, b: bi + 1 });
  }
  return out;
}
