/**
 * Co-authors' notes on the text. Each note, reply or "resolved" is a small file of its own that is
 * never changed afterwards, so notes written at the same time on two computers always merge (Google
 * Drive, git). A note remembers the words it's about and what stood around them, and finds them
 * again after the text has moved.
 */

export const NOTES_DIR = '.syntex-notes';

export interface NoteAnchor {
  /** The words the note is about */
  quote: string;
  /** Some text before and after them */
  before: string;
  after: string;
  /** 1-based line when the note was written */
  line: number;
}

interface Base {
  id: string;
  /** The note's own id, for everything that belongs to it */
  thread: string;
  /** ms since epoch */
  at: number;
  by: string;
}
export type NoteEvent = Base &
  (
    | { type: 'note'; file: string; text: string; anchor: NoteAnchor }
    | { type: 'reply'; text: string }
    | { type: 'resolve' | 'reopen' | 'delete' }
    /** The file the note is in was renamed */
    | { type: 'move'; file: string }
  );

type Body<T> = T extends unknown ? Omit<T, 'id' | 'at'> : never;
/** What the interface sends; the server adds the id and the time */
export type NewNoteEvent = Body<NoteEvent>;

export interface NoteThread {
  id: string;
  file: string;
  anchor: NoteAnchor;
  text: string;
  by: string;
  at: number;
  replies: { id: string; text: string; by: string; at: number }[];
  resolved: { by: string; at: number } | null;
}

/** The notes as they stand after all events, oldest first. */
export function noteThreads(events: NoteEvent[]): NoteThread[] {
  const threads = new Map<string, NoteThread>();
  const sorted = [...events].sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
  for (const e of sorted) {
    if (e.type === 'note') threads.set(e.id, { id: e.id, file: e.file, anchor: e.anchor, text: e.text, by: e.by, at: e.at, replies: [], resolved: null });
  }
  for (const e of sorted) {
    const t = threads.get(e.thread);
    if (!t) continue; // its note hasn't arrived yet
    if (e.type === 'reply') t.replies.push({ id: e.id, text: e.text, by: e.by, at: e.at });
    else if (e.type === 'resolve') t.resolved = { by: e.by, at: e.at };
    else if (e.type === 'reopen') t.resolved = null;
    else if (e.type === 'move') t.file = e.file;
    else if (e.type === 'delete') threads.delete(t.id);
  }
  return [...threads.values()];
}

const CONTEXT = 60;

export function anchorAt(text: string, from: number, to: number): NoteAnchor {
  let line = 1;
  for (let i = text.indexOf('\n'); i >= 0 && i < from; i = text.indexOf('\n', i + 1)) line++;
  return { quote: text.slice(from, to), before: text.slice(Math.max(0, from - CONTEXT), from), after: text.slice(to, to + CONTEXT), line };
}

const lineStart = (text: string, line: number) => {
  let at = 0;
  for (let n = 1; n < line; n++) {
    const nl = text.indexOf('\n', at);
    if (nl < 0) break;
    at = nl + 1;
  }
  return at;
};
const sharedEnd = (a: string, b: string) => {
  let n = 0;
  while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n++;
  return n;
};
const sharedStart = (a: string, b: string) => {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  return n;
};

/** Where a note's words are now; null when they're gone. */
export function locateAnchor(text: string, a: NoteAnchor): { from: number; to: number } | null {
  if (!a.quote) return null;
  // Fast exact check when surrounding context is unchanged (handles >2000 occurrences of short quotes).
  const fullNeedle = a.before + a.quote + a.after;
  if (a.before.length + a.after.length >= 12) {
    const exact = text.indexOf(fullNeedle);
    if (exact >= 0 && text.indexOf(fullNeedle, exact + 1) < 0) {
      const from = exact + a.before.length;
      return { from, to: from + a.quote.length };
    }
  }
  const near = lineStart(text, a.line);
  let best: { from: number; to: number } | null = null;
  let bestScore = -Infinity;
  const scoreAt = (i: number) => {
    const context = sharedEnd(text.slice(Math.max(0, i - CONTEXT), i), a.before) + sharedStart(text.slice(i + a.quote.length, i + a.quote.length + CONTEXT), a.after);
    const score = context - Math.min(20, Math.abs(i - near) / 500);
    if (score > bestScore) {
      bestScore = score;
      best = { from: i, to: i + a.quote.length };
    }
  };
  // Search outward from `near` so short quotes late in a large document aren't missed by the cap.
  let fwd = text.indexOf(a.quote, Math.max(0, near - 200));
  let bwd = near > 0 ? text.lastIndexOf(a.quote, near - 1) : -1;
  for (let n = 0; n < 2000 && (fwd >= 0 || bwd >= 0); ) {
    if (fwd >= 0) {
      scoreAt(fwd);
      n++;
      fwd = text.indexOf(a.quote, fwd + 1);
    }
    if (bwd >= 0 && n < 2000) {
      scoreAt(bwd);
      n++;
      bwd = bwd > 0 ? text.lastIndexOf(a.quote, bwd - 1) : -1;
    }
  }
  if (best) return best;
  // The words were edited: what stood before and after them still bounds the place
  for (const size of [CONTEXT, 30, 15]) {
    const before = a.before.slice(-size);
    const after = a.after.slice(0, size);
    if (before.trim().length < 8 || after.trim().length < 8) continue;
    const from = text.indexOf(before);
    if (from < 0 || text.indexOf(before, from + 1) >= 0) continue;
    const start = from + before.length;
    const end = text.indexOf(after, start);
    if (end > start && end - start < a.quote.length * 3 + 200) return { from: start, to: end };
  }
  return null;
}
