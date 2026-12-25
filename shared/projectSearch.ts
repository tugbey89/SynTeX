/** Search and replace in the project's text files. */

export interface SearchQuery {
  text: string;
  matchCase?: boolean;
  wholeWord?: boolean;
  regex?: boolean;
}

export interface Match {
  from: number;
  to: number;
  /** 1-based */
  line: number;
  /** The matched line, cut to a readable length around the match */
  before: string;
  match: string;
  after: string;
}

const LETTER = '[\\p{L}\\p{N}_]';

/** The query as a regular expression; null for an empty one. Throws on a faulty regular expression. */
export function queryRegExp(q: SearchQuery): RegExp | null {
  if (!q.text) return null;
  const source = q.regex ? q.text : q.text.replace(/[.*+?^${}()|[\]\\/-]/g, (c) => (c === '-' ? '\\x2d' : `\\${c}`));
  const flags = `gm${q.matchCase ? '' : 'i'}`;
  const full = q.wholeWord ? `(?<!${LETTER})(?:${source})(?!${LETTER})` : source;
  try {
    return new RegExp(full, `${flags}u`);
  } catch (e) {
    // Fine in an ordinary regular expression, but not in a Unicode one: \- or \_
    if (q.wholeWord) throw e;
    return new RegExp(full, flags);
  }
}

const CONTEXT_BEFORE = 40;
const CONTEXT_AFTER = 120;

export function findMatches(text: string, re: RegExp, limit = Infinity): Match[] {
  const out: Match[] = [];
  let line = 1;
  let counted = 0;
  for (const m of text.matchAll(re)) {
    if (!m[0]) continue; // an expression that also matches nothing, such as a*
    if (out.length >= limit) break;
    const from = m.index;
    const to = from + m[0].length;
    for (let i = text.indexOf('\n', counted); i >= 0 && i < from; i = text.indexOf('\n', i + 1)) {
      line++;
      counted = i + 1;
    }
    const start = text.lastIndexOf('\n', from - 1) + 1;
    const nl = text.indexOf('\n', to);
    const before = text.slice(from ? start : 0, from).trimStart();
    out.push({
      from,
      to,
      line,
      before: before.length > CONTEXT_BEFORE ? `…${before.slice(-CONTEXT_BEFORE)}` : before,
      match: m[0].length > 200 ? `${m[0].slice(0, 200)}…` : m[0],
      after: text.slice(to, Math.min(nl < 0 ? text.length : nl, to + CONTEXT_AFTER)),
    });
  }
  return out;
}

/** $1, $& and $<name> in the replacement of a regular expression; anything else is taken as it is. */
function expand(template: string, m: RegExpExecArray | RegExpMatchArray): string {
  return template.replace(/\$(?:(\$)|(&)|(\d{1,2})|<([^>]+)>)/g, (all, dollar, whole, n: string | undefined, name: string | undefined) => {
    if (dollar) return '$';
    if (whole) return m[0];
    if (name) return m.groups?.[name] ?? '';
    const i = Number(n);
    if (i > 0 && i < m.length) return m[i] ?? '';
    if (n && n.length === 2) {
      const d1 = Number(n[0]);
      if (d1 > 0 && d1 < m.length) return (m[d1] ?? '') + n[1];
    }
    return all;
  });
}

/** The text with every match replaced, or only the one at `only`. */
export function replaceMatches(text: string, re: RegExp, replacement: string, regex: boolean, only?: number): { text: string; count: number } {
  let out = '';
  let at = 0;
  let count = 0;
  for (const m of text.matchAll(re)) {
    if (!m[0] || (only !== undefined && m.index !== only)) continue;
    out += text.slice(at, m.index) + (regex ? expand(replacement, m) : replacement);
    at = m.index + m[0].length;
    count++;
  }
  return { text: out + text.slice(at), count };
}
