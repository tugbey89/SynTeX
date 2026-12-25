/**
 * Spell checking in the editor, with the checker built into Chromium (the desktop app's, or the
 * browser's own). Commands, formulas and arguments that aren't text are left alone.
 *
 * On its own Chromium only marks the paragraphs one types in. The desktop app can be asked about
 * words, so there the marks are drawn here, on all text in view.
 */
import { StateEffect, type Extension, type Range } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { nonProse } from '../../../shared/prose.ts';
import type { Span } from '../../../shared/latexText.ts';
import { desktop } from '../desktop';

export interface SpellSettings {
  on: boolean;
  /** Dictionaries of the desktop app; a browser uses the ones in its own settings */
  languages: string[];
}

export const SPELL_LANGUAGES: [string, string][] = [
  ['en-US', 'English (US)'],
  ['en-GB', 'English (UK)'],
  ['tr', 'Turkish'],
  ['de', 'German'],
  ['fr', 'French'],
  ['es', 'Spanish'],
];

const KEY = 'syntex.spelling';

export function loadSpelling(): SpellSettings {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? 'null') as SpellSettings | null;
    if (s && typeof s.on === 'boolean' && Array.isArray(s.languages)) return s;
  } catch {
    /* unreadable: the default */
  }
  return { on: false, languages: ['en-US'] };
}

export function saveSpelling(s: SpellSettings) {
  localStorage.setItem(KEY, JSON.stringify(s));
}

/** The desktop app can choose dictionaries and give suggestions. */
export const canChooseLanguages = !!desktop?.setSpelling;

/** Words, also with an apostrophe inside (don't, Türkiye'nin) */
const WORD = /[\p{L}\p{M}]+(?:['’][\p{L}\p{M}]+)*/gu;
/** Abbreviations, chemical formulas and names such as DFT, MoS2 and LaTeX aren't in dictionaries. */
const isName = (word: string, next: string) => /^.+\p{Lu}/u.test(word) || /\d/.test(next);

const checked = new Map<string, boolean>();
const MAX_CHECKED = 10_000;
const isWrong = (word: string): boolean => {
  let wrong = checked.get(word);
  if (wrong === undefined) {
    if (checked.size >= MAX_CHECKED) checked.clear();
    checked.set(word, (wrong = !!desktop?.misspelled?.(word)));
  }
  return wrong;
};
/** Whether words can be asked about: never cache a negative probe while dictionaries are still loading. */
const canAsk = () => !!desktop?.misspelled?.('qzxjvw');

const recheck = StateEffect.define<null>();
const views = new Set<EditorView>();
let later: number[] = [];
/** Checks everything again: after another language or a new word. A dictionary may still be loading, hence the repeats. */
export function recheckSpelling() {
  later.forEach((id) => window.clearTimeout(id));
  later = [0, 500, 2000, 5000, 15000, 40000].map((ms) =>
    window.setTimeout(() => {
      checked.clear();
      views.forEach((v) => v.dispatch({ effects: recheck.of(null) }));
    }, ms),
  );
}

const wrongMark = Decoration.mark({ class: 'cm-misspelled' });
const skip = Decoration.mark({ attributes: { spellcheck: 'false' } });
/** Longer documents aren't checked: finding what to skip on every key would slow typing down. */
const MAX_LENGTH = 600_000;
const PARSE_DEBOUNCE_MS = 250;

/** Merges overlapping line-expanded visible ranges so `spans` scanning stays monotonic. */
function mergedVisibleLines(view: EditorView): { start: number; end: number }[] {
  const ranges: { start: number; end: number }[] = [];
  for (const { from, to } of view.visibleRanges) {
    const start = view.state.doc.lineAt(from).from;
    const end = view.state.doc.lineAt(to).to;
    const prev = ranges.at(-1);
    if (prev && start <= prev.end) prev.end = Math.max(prev.end, end);
    else ranges.push({ start, end });
  }
  return ranges;
}

const skipper = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    spans: Span[];
    private timer: number | undefined;
    constructor(readonly view: EditorView) {
      views.add(view);
      this.spans = this.find(view);
      this.decorations = this.build(view);
    }
    find(view: EditorView): Span[] {
      const length = view.state.doc.length;
      return length > MAX_LENGTH ? [{ from: 0, to: length }] : nonProse(view.state.doc.toString());
    }
    build(view: EditorView): DecorationSet {
      const marks: Range<Decoration>[] = [];
      if (canAsk()) return this.wrongWords(view);
      for (const { from, to } of view.visibleRanges) {
        for (const s of this.spans) {
          if (s.to <= from) continue;
          if (s.from >= to) break;
          const a = Math.max(s.from, from);
          const b = Math.min(s.to, to);
          if (a < b && marks.at(-1)?.from !== a) marks.push(skip.range(a, b));
        }
      }
      return Decoration.set(marks, true);
    }
    wrongWords(view: EditorView): DecorationSet {
      const marks: Range<Decoration>[] = [];
      const { head, empty } = view.state.selection.main;
      let i = 0;
      for (const { start, end } of mergedVisibleLines(view)) {
        const text = view.state.sliceDoc(start, end);
        for (const m of text.matchAll(WORD)) {
          const a = start + m.index;
          const b = a + m[0].length;
          while (i < this.spans.length && this.spans[i].to <= a) i++;
          if (i < this.spans.length && this.spans[i].from < b) continue;
          // The word being typed isn't finished
          if (m[0].length < 2 || (empty && head === b && view.hasFocus)) continue;
          if (!isName(m[0], text[m.index + m[0].length] ?? '') && isWrong(m[0])) marks.push(wrongMark.range(a, b));
        }
      }
      return Decoration.set(marks, true);
    }
    update(u: ViewUpdate) {
      const again = u.transactions.some((t) => t.effects.some((e) => e.is(recheck)));
      if (again) {
        window.clearTimeout(this.timer);
        this.timer = undefined;
        this.spans = this.find(u.view);
        this.decorations = this.build(u.view);
        return;
      }
      if (u.docChanged) {
        // Map existing spans cheaply during rapid typing and debounce the full nonProse() re-parse.
        const mapped: Span[] = [];
        for (const s of this.spans) {
          const from = u.changes.mapPos(s.from, 1);
          const to = u.changes.mapPos(s.to, -1);
          if (to > from) mapped.push({ from, to });
        }
        this.spans = mapped;
        this.decorations = this.build(u.view);
        window.clearTimeout(this.timer);
        this.timer = window.setTimeout(() => {
          this.timer = undefined;
          if (!views.has(this.view)) return;
          this.view.dispatch({ effects: recheck.of(null) });
        }, PARSE_DEBOUNCE_MS);
        return;
      }
      if (u.viewportChanged || u.selectionSet || u.focusChanged) this.decorations = this.build(u.view);
    }
    destroy() {
      window.clearTimeout(this.timer);
      views.delete(this.view);
    }
  },
  { decorations: (p) => p.decorations },
);

export const spelling: Extension = [EditorView.contentAttributes.of(() => ({ spellcheck: canAsk() ? 'false' : 'true' })), skipper];

/** Files with text to check */
export const isProse = (path: string | null) => !!path && /\.(tex|md|txt)$/i.test(path);

/** The word at a position, and what it could have been; null when it's spelled right (or that's unknown). */
export function misspelledAt(view: EditorView, pos: number): { from: number; to: number; word: string; suggestions: string[] } | null {
  if (!desktop?.misspelled) return null;
  const line = view.state.doc.lineAt(pos);
  const at = pos - line.from;
  let from = at;
  let to = at;
  const letter = (i: number) => /[\p{L}\p{M}'’]/u.test(line.text[i] ?? '');
  while (from > 0 && letter(from - 1)) from--;
  while (letter(to)) to++;
  while (from < to && /['’]/.test(line.text[from])) from++;
  while (to > from && /['’]/.test(line.text[to - 1])) to--;
  const word = line.text.slice(from, to);
  if (word.length < 2 || isName(word, line.text[to] ?? '')) return null;
  const plugin = view.plugin(skipper);
  const spans =
    plugin?.spans ??
    (view.state.doc.length > MAX_LENGTH ? [{ from: 0, to: view.state.doc.length }] : nonProse(view.state.doc.toString()));
  if (spans.some((s) => s.from < line.from + to && s.to > line.from + from)) return null;
  const suggestions = desktop.misspelled(word);
  return suggestions && { from: line.from + from, to: line.from + to, word, suggestions };
}
