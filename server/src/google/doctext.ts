// Plain text ↔ Google Doc: reading a Doc's text and turning text changes into Docs API requests.
// Pure functions, no network.
//
// A project file is kept in its Doc as plain text, one paragraph per line. Docs API indices are
// UTF-16 code units, like JavaScript string indices, and the body starts at index 1. The body
// always ends with a newline that can't be deleted; it isn't part of the file's text.
import { textEdits } from '../../../shared/merge.ts';

/** The parts of a Docs API document this module reads. */
export interface DocsDocument {
  documentId?: string;
  revisionId?: string;
  body?: { content?: StructuralElement[] };
}

interface StructuralElement {
  startIndex?: number;
  endIndex?: number;
  paragraph?: { elements?: { startIndex?: number; endIndex?: number; textRun?: { content?: string } }[] };
  table?: { tableRows?: { tableCells?: { content?: StructuralElement[] }[] }[] };
  tableOfContents?: { content?: StructuralElement[] };
}

/** Maps text offsets to document indices. */
export interface Segment {
  text: number;
  doc: number;
  length: number;
}

export interface DocText {
  text: string;
  revisionId: string;
  segments: Segment[];
  /** Index of the body's final, undeletable newline. */
  endIndex: number;
}

/**
 * Reads a Doc's text: the text runs of all paragraphs (also inside tables), in order. Docs' line
 * breaks inside a paragraph (\u000b, Shift+Enter) become ordinary line breaks. Formatting is
 * ignored; images and other non-text elements are skipped.
 */
export function readDoc(doc: DocsDocument): DocText {
  const segments: Segment[] = [];
  let text = '';
  let endIndex = 1;
  const walk = (content: StructuralElement[] | undefined) => {
    for (const el of content ?? []) {
      if (el.endIndex !== undefined) endIndex = Math.max(endIndex, el.endIndex - 1);
      for (const pe of el.paragraph?.elements ?? []) {
        const run = pe.textRun?.content;
        if (!run || pe.startIndex === undefined) continue;
        const prev = segments[segments.length - 1];
        if (prev && prev.text + prev.length === text.length && prev.doc + prev.length === pe.startIndex) prev.length += run.length;
        else segments.push({ text: text.length, doc: pe.startIndex, length: run.length });
        text += run.replace(/\u000b/g, '\n');
      }
      for (const row of el.table?.tableRows ?? []) for (const cell of row.tableCells ?? []) walk(cell.content);
      walk(el.tableOfContents?.content);
    }
  };
  walk(doc.body?.content);
  // The final newline belongs to Docs, not to the file.
  if (text.endsWith('\n')) {
    text = text.slice(0, -1);
    const last = segments[segments.length - 1];
    if (last) {
      last.length--;
      if (!last.length) segments.pop();
    }
  }
  return { text, revisionId: doc.revisionId ?? '', segments, endIndex };
}

/** Document index of a text offset; the text's end maps to the final newline. */
export function docIndex(d: Pick<DocText, 'segments' | 'endIndex'>, offset: number): number {
  for (const s of d.segments) {
    if (offset < s.text + s.length) return s.doc + Math.max(0, offset - s.text);
  }
  const last = d.segments[d.segments.length - 1];
  if (last && offset === last.text + last.length) {
    // Right after the last character: the next index, unless a gap (image) follows; then the end.
    return last.doc + last.length;
  }
  return d.endIndex;
}

export type DocsRequest =
  | { deleteContentRange: { range: { startIndex: number; endIndex: number } } }
  | { insertText: { location: { index: number }; text: string } };

/**
 * Docs API requests that turn the Doc's text (`from`) into `to`. Sent with
 * writeControl.targetRevisionId = from.revisionId, so the indices refer to that revision and
 * Google merges them with changes others made since. The requests run from the end of the
 * document to its start, so earlier indices don't shift.
 */
export function editRequests(from: DocText, to: string): DocsRequest[] {
  const out: DocsRequest[] = [];
  const edits = textEdits(from.text, to).sort((a, b) => b.from - a.from);
  for (const e of edits) {
    const start = docIndex(from, e.from);
    if (e.to > e.from) {
      const end = docIndex(from, e.to);
      if (end > start) out.push({ deleteContentRange: { range: { startIndex: start, endIndex: end } } });
    }
    if (e.insert) out.push({ insertText: { location: { index: start }, text: cleanForDocs(e.insert) } });
  }
  return out;
}

/** Text Docs accepts: control characters other than tab and newline are dropped. */
export function cleanForDocs(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
}

/** Requests that put `text` into a new, empty Doc. */
export function initialRequests(text: string): DocsRequest[] {
  const clean = cleanForDocs(text);
  return clean ? [{ insertText: { location: { index: 1 }, text: clean } }] : [];
}

/** Characters Docs' automatic substitutions introduce, which break LaTeX. */
const SMART = /[\u2018\u2019\u201c\u201d\u2013\u2014\u2026]/g;

/**
 * Line numbers (1-based) of `next` where typographic quotes, dashes or an ellipsis were added
 * compared with `prev`: typically Docs' automatic substitutions when someone edits the Doc in
 * the browser. They may also be intended (Turkish text), so they're reported, never changed.
 */
export function newSmartCharacters(prev: string, next: string): number[] {
  const lines = new Set<number>();
  let delta = 0;
  for (const e of textEdits(prev, next)) {
    const at = e.from + delta;
    for (const m of e.insert.matchAll(SMART)) {
      const pos = at + m.index;
      lines.add(next.slice(0, pos).split('\n').length);
    }
    delta += e.insert.length - (e.to - e.from);
  }
  return [...lines].sort((a, b) => a - b);
}
