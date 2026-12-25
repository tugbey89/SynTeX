/** Which parts of LaTeX source aren't written language: a spell checker leaves them alone. */
import { maskSource, sourceParts, type Span } from './latexText.ts';

/** Commands whose braced arguments are read as text; every other command's arguments are skipped. */
const TEXT = new Set([
  'part', 'chapter', 'section', 'subsection', 'subsubsection', 'paragraph', 'subparagraph', 'title', 'caption', 'captionof', 'footnote', 'footnotetext', 'thanks', 'abstract', 'keywords',
  'textbf', 'textit', 'emph', 'textsc', 'textrm', 'textsf', 'textsl', 'textup', 'textmd', 'textnormal', 'underline', 'uline', 'enquote', 'mbox', 'todo', 'added', 'highlight', 'hl', 'textcolor', 'item', 'intertext', 'shortintertext',
]);
/** Of these, the first argument isn't text */
const SECOND = new Set(['textcolor', 'captionof']);
const MATH_ENV = /^(?:equation|align|alignat|gather|multline|eqnarray|displaymath|math|flalign|dmath|subequations|tikzpicture|tabular\*|thebibliography|pgfpicture|axis|array)\*?$/;

/** Spans to skip, in order and not overlapping. */
export function nonProse(text: string): Span[] {
  const out: Span[] = [];
  const add = (from: number, to: number) => {
    const last = out.at(-1);
    if (last && from <= last.to) last.to = Math.max(last.to, to);
    else if (to > from) out.push({ from, to });
  };
  const parts = sourceParts(text);
  const skips = [...parts.comments, ...parts.verbatim].sort((a, b) => a.from - b.from);
  let skipIdx = 0;
  const group = (at: number, close: string): number => {
    let depth = 0;
    for (let i = at; i < text.length; i++) {
      const c = text[i];
      if (c === '\\') i++;
      else if (c === '\n' && text[i + 1] === '\n') return -1; // never closed: don't take the rest of the file
      else if (c === text[at]) depth++;
      else if (c === close && --depth === 0) return i + 1;
    }
    return -1;
  };
  let i = 0;
  // Detect \begin{document} on masked source so `% \begin{document}` doesn't break preamble detection.
  const begin = maskSource(text).indexOf('\\begin{document}');
  let inPreamble = begin >= 0;
  /** End of an active preamble prose argument (like \title{...}) where commands/math are still scanned. */
  let proseUntil = -1;
  while (i < text.length) {
    if (inPreamble && i >= begin) inPreamble = false;
    while (skipIdx < skips.length && skips[skipIdx].to <= i) skipIdx++;
    if (skipIdx < skips.length && i >= skips[skipIdx].from) {
      const to = skips[skipIdx].to;
      add(i, to);
      i = to;
      continue;
    }
    const c = text[i];
    if (c === '$') {
      const two = text[i + 1] === '$';
      let e = i + (two ? 2 : 1);
      while (e < text.length && text[e] !== '$') {
        if (!two && text[e] === '\n' && text[e + 1] === '\n') break;
        e += text[e] === '\\' ? 2 : 1;
      }
      e = Math.min(text.length, e + (two ? 2 : 1));
      add(i, e);
      i = e;
      continue;
    }
    if (c !== '\\') {
      if (inPreamble && i >= proseUntil) add(i, i + 1);
      i++;
      continue;
    }
    const m = /^\\([a-zA-Z@]+)\*?/.exec(text.slice(i, i + 50));
    if (!m) {
      const two = text.slice(i, i + 2);
      const close = two === '\\(' ? '\\)' : two === '\\[' ? '\\]' : null;
      if (close) {
        const e = text.indexOf(close, i);
        const end = e < 0 ? i + 2 : e + 2;
        add(i, end);
        i = end;
      } else if (/["'`^~=.]/.test(two[1] ?? '')) {
        i = accented(i);
      } else {
        add(i, i + 2);
        i += 2;
      }
      continue;
    }
    if (/^(?:[cuvHkrdbtij]|ss|o|O|l|L|ae|AE|oe|OE|aa|AA)$/.test(m[1])) {
      i = accented(i);
      continue;
    }
    let e = i + m[0].length;
    const env = m[1] === 'begin' ? /^\s*\{([^{}]*)\}/.exec(text.slice(e, e + 60)) : null;
    if (env && MATH_ENV.test(env[1])) {
      const close = text.indexOf(`\\end{${env[1]}}`, e);
      const end = close < 0 ? e + env[0].length : close + 6 + env[1].length;
      add(i, end);
      i = end;
      continue;
    }
    const prose = TEXT.has(m[1]);
    let args = 0;
    for (;;) {
      if (text[e] === '[') {
        const g = group(e, ']');
        if (g < 0) break;
        e = g;
      } else if (text[e] === '{' && !(prose && args === (SECOND.has(m[1]) ? 1 : 0))) {
        const g = group(e, '}');
        if (g < 0) break;
        e = g;
        args++;
      } else break;
    }
    add(i, e);
    i = e;
    if (prose && inPreamble && text[e] === '{') {
      // \title{…} in the preamble is prose, but keep scanning inside it so nested commands/math are still skipped.
      const g = group(e, '}');
      if (g > 0) proseUntil = Math.max(proseUntil, g);
    }
  }
  return out;

  /** A word with an accent command (Schr\"odinger) can't be looked up: all of it is skipped. */
  function accented(at: number): number {
    let from = at;
    while (from > 0 && /[\p{L}}]/u.test(text[from - 1])) from--;
    let to = at;
    for (;;) {
      const a = /^(?:\\["'`^~=.]\s?\{?\\?[a-zA-Z]?\}?|\\[a-zA-Z]{1,2}(?![a-zA-Z])(?:\{\\?[a-zA-Z]?\}|\s)?|\p{L})/u.exec(text.slice(to, to + 12));
      if (!a) break;
      to += a[0].length;
      // Trailing space terminates the word after macros like `\o `, `\aa `, `\ss `.
      if (/\s$/.test(a[0])) {
        to--;
        break;
      }
    }
    to = Math.max(to, at + 1);
    while (out.length && out.at(-1)!.from >= from) out.pop();
    add(from, to);
    return to;
  }
}
