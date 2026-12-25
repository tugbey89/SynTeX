import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { Prec, RangeSetBuilder, StateField, type EditorState, type Extension } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view';
import { tags } from '@lezer/highlight';

/**
 * Colours for LaTeX source (tokens from the stex mode). It replaces CodeMirror's default style,
 * which is only a fallback and switches off as soon as any other style is present. Comments are grey
 * italics, so they aren't confused with optional arguments such as [english].
 */
export const latexHighlight: Extension = Prec.high(
  syntaxHighlighting(
    HighlightStyle.define([
      // \section, \usepackage, \textbf …
      { tag: tags.tagName, color: 'var(--syn-command)' },
      // {article}, {figure}, labels, citation keys
      { tag: tags.atom, color: 'var(--syn-env)' },
      // $ … $, \[ \], & and other math/alignment markers
      { tag: tags.keyword, color: 'var(--syn-keyword)' },
      // letters inside math
      { tag: tags.special(tags.variableName), color: 'var(--syn-special)' },
      { tag: tags.number, color: 'var(--syn-number)' },
      { tag: [tags.string, tags.standard(tags.variableName)], color: 'var(--syn-arg)' },
      { tag: tags.bracket, color: 'var(--syn-bracket)' },
      { tag: tags.invalid, color: 'var(--fail)', textDecoration: 'underline wavy' },
      { tag: tags.comment, color: 'var(--syn-comment)', fontStyle: 'italic' },
    ]),
  ),
);

/** Where a LaTeX comment starts in a line: the first % that isn't escaped as \%. -1 if none. */
export function commentStart(line: string): number {
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '\\') i++; // skips the escaped character (\% \\ …)
    else if (c === '%') return i;
  }
  return -1;
}

class HiddenLines extends WidgetType {
  constructor(
    readonly count: number,
    readonly onReveal: () => void,
  ) {
    super();
  }
  eq(other: HiddenLines) {
    return other.count === this.count;
  }
  toDOM() {
    const el = document.createElement('div');
    el.className = 'cm-hidden-comments';
    el.textContent = `% ⋯ ${this.count} comment ${this.count === 1 ? 'line' : 'lines'} hidden`;
    el.title = 'Click to show comments';
    el.onmousedown = (e) => {
      e.preventDefault();
      this.onReveal();
    };
    return el;
  }
  ignoreEvent() {
    return false;
  }
}

class HiddenTail extends WidgetType {
  constructor(readonly onReveal: () => void) {
    super();
  }
  eq() {
    return true;
  }
  toDOM() {
    const el = document.createElement('span');
    el.className = 'cm-hidden-comment-tail';
    el.textContent = '%…';
    el.title = 'Comment hidden; click to show comments';
    el.onmousedown = (e) => {
      e.preventDefault();
      this.onReveal();
    };
    return el;
  }
  ignoreEvent() {
    return false;
  }
}

/**
 * Hides comment lines (runs of them become one "⋯ N comment lines hidden" bar) and comments at
 * the end of a line. The lines with the cursor stay visible, so a comment being typed doesn't
 * vanish. Nothing in the document changes.
 */
export function hideComments(onReveal: () => void): Extension {
  const build = (state: EditorState): DecorationSet => {
    const doc = state.doc;
    const cursor = new Set(state.selection.ranges.map((r) => doc.lineAt(r.head).number));
    const b = new RangeSetBuilder<Decoration>();
    let n = 1;
    while (n <= doc.lines) {
      const line = doc.line(n);
      const at = commentStart(line.text);
      const whole = at >= 0 && !line.text.slice(0, at).trim();
      if (whole && !cursor.has(n)) {
        let last = n;
        while (last < doc.lines && !cursor.has(last + 1)) {
          const t = doc.line(last + 1).text;
          const s = commentStart(t);
          if (s < 0 || t.slice(0, s).trim()) break;
          last++;
        }
        b.add(line.from, doc.line(last).to, Decoration.replace({ widget: new HiddenLines(last - n + 1, onReveal), block: true }));
        n = last + 1;
        continue;
      }
      if (at > 0 && !whole && !cursor.has(n)) {
        // Keep the whitespace before the comment out of view too
        const from = line.from + line.text.slice(0, at).trimEnd().length;
        b.add(from, line.to, Decoration.replace({ widget: new HiddenTail(onReveal) }));
      }
      n++;
    }
    return b.finish();
  };

  const hasComment = (doc: EditorState['doc'], lineNo: number) => lineNo >= 1 && lineNo <= doc.lines && commentStart(doc.line(lineNo).text) >= 0;

  const field = StateField.define<DecorationSet>({
    create: build,
    update(deco, tr) {
      if (tr.docChanged) {
        // Fast-path: single-line edits that neither introduce newlines nor touch a line with `%`
        // can just map existing decorations in O(log N) instead of rescanning all doc.lines.
        let needsRebuild = false;
        tr.changes.iterChanges((fromA, toA, fromB, toB, inserted) => {
          if (needsRebuild) return;
          if (inserted.lines > 1 || tr.startState.doc.lineAt(fromA).number !== tr.startState.doc.lineAt(toA).number) {
            needsRebuild = true;
            return;
          }
          const oldLine = tr.startState.doc.lineAt(fromA).number;
          const newLine = tr.state.doc.lineAt(fromB).number;
          if (hasComment(tr.startState.doc, oldLine) || hasComment(tr.state.doc, newLine)) needsRebuild = true;
        });
        if (!needsRebuild) {
          const oldLines = tr.startState.selection.ranges.map((r) => tr.startState.doc.lineAt(r.head).number);
          const newLines = tr.state.selection.ranges.map((r) => tr.state.doc.lineAt(r.head).number);
          if (oldLines.join() !== newLines.join()) {
            needsRebuild =
              oldLines.some((n) => hasComment(tr.startState.doc, n)) || newLines.some((n) => hasComment(tr.state.doc, n));
          }
        }
        return needsRebuild ? build(tr.state) : deco.map(tr.changes);
      }
      if (tr.selection) {
        const doc = tr.state.doc;
        const before = tr.startState.selection.ranges.map((r) => tr.startState.doc.lineAt(r.head).number);
        const after = tr.state.selection.ranges.map((r) => doc.lineAt(r.head).number);
        if (before.join() !== after.join()) {
          // Only rebuild if the cursor left or entered a line containing a comment.
          if (before.some((n) => hasComment(doc, n)) || after.some((n) => hasComment(doc, n))) return build(tr.state);
        }
      }
      return deco;
    },
    provide: (f) => [EditorView.decorations.from(f), EditorView.atomicRanges.of((v) => v.state.field(f))],
  });
  return field;
}
