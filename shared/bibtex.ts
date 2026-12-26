/**
 * Simple BibTeX parser and formatter, shared by the server and the interface.
 * Not a full BibTeX implementation: it doesn't expand @string macros, but it reads the
 * usual entries in papers (nested braces, quotes, bare numbers/months) correctly.
 */

export interface BibField {
  /** The value with outer braces or quotes removed. */
  value: string;
  /** Was the value bare (e.g. `year = 2020`, `month = may`)? */
  bare: boolean;
}

export interface BibEntry {
  type: string;
  key: string;
  fields: Record<string, BibField>;
}

const SKIP_TYPES = new Set(['comment', 'string', 'preamble']);

export const parseBib = (text: string): BibEntry[] => locateBib(text).map(({ type, key, fields }) => ({ type, key, fields }));

/** An entry and its place in the file: from the @ to after the closing brace */
export type PlacedEntry = BibEntry & { from: number; to: number };

export function locateBib(text: string): PlacedEntry[] {
  const entries: PlacedEntry[] = [];
  let i = 0;
  while (i < text.length) {
    // Skip % line comments outside entries so commented-out @article{...} isn't parsed.
    const at = text.indexOf('@', i);
    if (at < 0) break;
    const lineStart = text.lastIndexOf('\n', at - 1) + 1;
    const prefix = text.slice(lineStart, at);
    if (/(?:^|[^\\])(?:\\\\)*%/.test(prefix)) {
      const nl = text.indexOf('\n', at);
      i = nl < 0 ? text.length : nl + 1;
      continue;
    }
    const head = /^@\s*([A-Za-z]+)\s*([{(])/.exec(text.slice(at, at + 60));
    if (!head) {
      i = at + 1;
      continue;
    }
    const type = head[1].toLowerCase();
    const close = head[2] === '{' ? '}' : ')';
    let p = at + head[0].length;
    if (SKIP_TYPES.has(type)) {
      i = skipBalanced(text, p - 1);
      continue;
    }
    const comma = text.indexOf(',', p);
    const end = text.indexOf(close, p);
    if (comma < 0 || (end >= 0 && end < comma)) {
      i = p;
      continue;
    }
    const key = text.slice(p, comma).trim();
    p = comma + 1;
    const fields: Record<string, BibField> = {};

    while (p < text.length) {
      while (p < text.length && /[\s,]/.test(text[p])) p++;
      if (text[p] === close || p >= text.length) {
        p++;
        break;
      }
      const eq = text.indexOf('=', p);
      if (eq < 0) break;
      const name = text.slice(p, eq).trim().toLowerCase();
      p = eq + 1;
      while (/\s/.test(text[p])) p++;
      const start = p;
      let depth = 0;
      let inQuote = false;
      for (; p < text.length; p++) {
        const c = text[p];
        if (c === '\\') {
          p++;
          continue;
        }
        if (c === '"' && depth === 0) {
          inQuote = !inQuote;
        } else if (!inQuote && c === '{') {
          depth++;
        } else if (!inQuote && c === '}') {
          if (depth === 0) break; // end of the entry
          depth--;
        } else if ((c === ',' || c === close) && depth === 0 && !inQuote) {
          break;
        }
      }
      const raw = text.slice(start, p).trim();
      if (name) fields[name] = unwrap(raw);
    }
    entries.push({ type, key, fields, from: at, to: Math.min(p, text.length) });
    i = p;
  }
  return entries;
}

function skipBalanced(text: string, openIdx: number): number {
  const open = text[openIdx];
  const close = open === '{' ? '}' : open === '(' ? ')' : '';
  if (!close) return openIdx + 1;
  let depth = 0;
  let inQuote = false;
  for (let p = openIdx; p < text.length; p++) {
    const c = text[p];
    if (c === '\\') {
      p++;
      continue;
    }
    if (c === '"' && depth === 1) {
      inQuote = !inQuote;
      continue;
    }
    if (inQuote) continue;
    if (c === open) depth++;
    else if (c === close) {
      depth--;
      if (depth === 0) return p + 1;
    }
  }
  return text.length;
}

function unwrap(raw: string): BibField {
  if ((raw.startsWith('{') && raw.endsWith('}')) || (raw.startsWith('"') && raw.endsWith('"'))) {
    return { value: raw.slice(1, -1).trim(), bare: false };
  }
  return { value: raw, bare: true };
}

/** An entry's text with fields set to new values; its other fields and their layout stay as they are. */
export function setFields(entry: string, values: Record<string, string>): string {
  for (const [name, value] of Object.entries(values)) {
    const spot = fieldSpan(entry, name);
    if (spot) {
      entry = `${entry.slice(0, spot.from)}{${value}}${entry.slice(spot.to)}`;
      continue;
    }
    const head = /^@\s*[A-Za-z]+\s*[{(][^,]*,/.exec(entry);
    if (!head) return entry;
    const indent = /^[ \t]*\r?\n([ \t]*)/.exec(entry.slice(head[0].length))?.[1] ?? '  ';
    entry = `${head[0]}\n${indent}${name} = {${value}},${entry.slice(head[0].length)}`;
  }
  return entry;
}

/** Where a field's value stands in an entry, with its braces or quotes */
function fieldSpan(entry: string, name: string): { from: number; to: number } | null {
  let depth = 0;
  let quoted = false;
  let from = -1;
  for (let i = entry.search(/[{(]/) + 1; i > 0 && i < entry.length; i++) {
    const c = entry[i];
    if (c === '\\') {
      i++;
      continue;
    }
    if (from >= 0 && depth === 0 && !quoted && /[,})]/.test(c)) return { from, to: from + entry.slice(from, i).trimEnd().length };
    if (c === '"' && depth === 0) quoted = !quoted;
    else if (!quoted && c === '{') depth++;
    else if (!quoted && c === '}') depth--;
    else if (from < 0 && depth === 0 && !quoted && c === '=' && new RegExp(`[,\\s]${name}\\s*$`, 'i').test(entry.slice(0, i))) {
      from = i + 1 + /^\s*/.exec(entry.slice(i + 1))![0].length;
      i = from - 1;
    }
  }
  return null;
}

const FIELD_ORDER = [
  'author', 'editor', 'title', 'journal', 'booktitle', 'year', 'month', 'volume', 'number',
  'pages', 'publisher', 'address', 'edition', 'doi', 'url', 'issn', 'isbn', 'note',
];

export function formatEntry(e: BibEntry): string {
  const names = Object.keys(e.fields).sort((a, b) => {
    const ia = FIELD_ORDER.indexOf(a);
    const ib = FIELD_ORDER.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
  });
  const width = Math.max(...names.map((n) => n.length), 0);
  const lines = names.map((n) => {
    const f = e.fields[n];
    const val = f.bare && /^[A-Za-z0-9]+$/.test(f.value) ? f.value : `{${f.value}}`;
    return `  ${n.padEnd(width)} = ${val}`;
  });
  return `@${e.type}{${e.key},\n${lines.join(',\n')}\n}`;
}

/** Folds Turkish and accented letters to ASCII: "Çağlar" → "caglar". */
export function asciiFold(s: string): string {
  return s
    .replace(/\\(ss|aa|AA|ae|AE|oe|OE|o|O|l|L)(?:\{\}|(?![a-zA-Z]))\s*/g, (_, cmd: string) => cmd)
    .replace(/ı/g, 'i')
    .replace(/İ/g, 'I')
    .replace(/ß/g, 'ss')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\\[a-zA-Z]+\s*|[{}\\'"`^~]/g, '');
}

const STOP_WORDS = new Set([
  'a', 'an', 'the', 'on', 'of', 'in', 'for', 'and', 'to', 'with', 'by', 'at', 'from', 'is', 'are',
  'can', 'be', 'bir', 've', 'ile', 'icin', 'bu',
]);

/** Builds a unique key of the form "surname + year + first meaningful title word". */
export function makeKey(fields: Record<string, BibField>, existing: Iterable<string>): string {
  const taken = new Set([...existing].map((k) => k.toLowerCase()));
  const author = fields.author?.value ?? fields.editor?.value ?? '';
  const first = author.split(/\s+and\s+/i)[0] ?? '';
  const last = first.includes(',') ? first.split(',')[0] : (first.trim().split(/\s+/).pop() ?? '');
  const name = asciiFold(last).toLowerCase().replace(/[^a-z]/g, '') || 'anon';
  const year = (fields.year?.value ?? '').replace(/\D/g, '').slice(0, 4);
  const word =
    asciiFold(fields.title?.value ?? '')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .find((w) => w.length > 2 && !STOP_WORDS.has(w)) ?? '';
  const base = `${name}${year}${word}`;
  let key = base;
  for (let n = 0; taken.has(key.toLowerCase()); n++) {
    key = base + String.fromCharCode(97 + (n % 26)) + (n >= 26 ? Math.floor(n / 26) : '');
  }
  return key;
}

export function normalizeDoi(input: string): string | null {
  const doi = input
    .trim()
    .replace(/^doi:\s*/i, '')
    .replace(/^https?:\/\/(dx\.)?doi\.org\//i, '')
    .trim();
  return /^10\.\d{4,9}\/\S+$/.test(doi) ? doi : null;
}
