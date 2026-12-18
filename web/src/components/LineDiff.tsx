import { diffLines, type LineOp } from '../../../shared/diff.ts';

type Hunk = { ops: LineOp[]; skipped: number };

/** Changed lines with two lines of context; long unchanged stretches are folded. */
function hunks(ops: LineOp[], context = 2): Hunk[] {
  const keep = ops.map(() => false);
  ops.forEach((o, i) => {
    if (o.op === 'eq') return;
    for (let k = Math.max(0, i - context); k <= Math.min(ops.length - 1, i + context); k++) keep[k] = true;
  });
  const out: Hunk[] = [];
  let skipped = 0;
  let cur: LineOp[] | null = null;
  ops.forEach((o, i) => {
    if (!keep[i]) {
      if (cur) {
        out.push({ ops: cur, skipped });
        cur = null;
        skipped = 0;
      }
      skipped++;
      return;
    }
    (cur ??= []).push(o);
  });
  if (cur) out.push({ ops: cur, skipped });
  return out;
}

export function lineChanges(before: string, after: string) {
  // An empty text has one empty line; a new or deleted file only has lines on one side
  const ops = diffLines(before, after).filter((o) => !(o.op === 'del' && !before) && !(o.op === 'ins' && !after));
  return { ops, added: ops.filter((o) => o.op === 'ins').length, removed: ops.filter((o) => o.op === 'del').length };
}

/** The changed lines, with a little of what's around them. */
export function LineDiff({ ops }: { ops: LineOp[] }) {
  return (
    <>
      {hunks(ops).map((h, i) => (
        <div key={i}>
          {h.skipped > 0 && <div className="hunk-gap">⋯ {h.skipped} unchanged lines</div>}
          <pre className="line-diff">
            {h.ops.map((o, k) => (
              <div key={k} className={o.op}>
                <span className="ln">{o.op === 'ins' ? '' : o.a}</span>
                <span className="mark">{o.op === 'del' ? '−' : o.op === 'ins' ? '+' : ' '}</span>
                {o.line || ' '}
              </div>
            ))}
          </pre>
        </div>
      ))}
    </>
  );
}
