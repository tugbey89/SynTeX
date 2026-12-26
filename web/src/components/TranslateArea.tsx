import { useCallback, useEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import { detectOnPage } from '../../../shared/languages.ts';
import { WORD_RE } from '../../../shared/pdfWords.ts';
import { usePdfTranslate } from '../lib/pdfTranslate';
import { PassagePopup } from './PassagePopup';
import { WordPopup } from './WordPopup';

interface Open {
  text: string;
  /** The text around it: it tells the language, and the word's meaning */
  around: string;
  word: boolean;
  source: string | null;
  pos: { left: number; top: number; above: boolean; width: number };
}

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();
/** More than any sentence shown here has */
const MAX_AROUND = 1000;

/** The text now selected inside `el`, if there is any */
export function selectionIn(el: Element): Selection | null {
  const s = window.getSelection();
  return s && !s.isCollapsed && s.toString().trim() && el.contains(s.anchorNode) && el.contains(s.focusNode) ? s : null;
}

/**
 * A scrolling area whose text can be translated as on the PDF, when that's on in the settings:
 * double-click a word or drag over a passage, and the translation opens under it.
 */
export function TranslateArea({ className, areaRef, children }: { className: string; areaRef: Ref<HTMLDivElement>; children: ReactNode }) {
  const on = usePdfTranslate();
  const area = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState<Open | null>(null);
  const close = useCallback(() => setOpen(null), []);
  const cleanup = useRef<(() => void) | null>(null);
  useEffect(() => () => cleanup.current?.(), []);
  useEffect(() => {
    if (!on) setOpen(null);
  }, [on]);

  const show = () => {
    const el = area.current;
    const selection = el && selectionIn(el);
    if (!el || !selection) return;
    const text = oneLine(selection.toString());
    if (!/\p{L}{2}/u.test(text)) return;
    const range = selection.getRangeAt(0);
    const rects = [...range.getClientRects()].filter((r) => r.width > 0);
    if (!rects.length) return;
    const start = range.startContainer;
    const around = oneLine((start instanceof Text ? start.data : text).slice(0, MAX_AROUND));
    const one = text.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '');
    const word = WORD_RE.test(one);
    const box = el.getBoundingClientRect();
    const top = Math.min(...rects.map((r) => r.top));
    const bottom = Math.max(...rects.map((r) => r.bottom));
    const width = Math.min(440, el.clientWidth - 16);
    const above = box.bottom - bottom < 300 && top - box.top > box.bottom - bottom;
    setOpen({
      text: word ? one.replace(/['’]s$/i, '') : text,
      around,
      word,
      source: detectOnPage(word ? around : text, around),
      pos: {
        left: Math.max(8, Math.min(rects[0].left - box.left - 12, el.clientWidth - width - 8)),
        top: (above ? top - box.top - 6 : bottom - box.top + 6) + el.scrollTop,
        above,
        width,
      },
    });
  };

  return (
    <div
      className={className}
      ref={(el) => {
        area.current = el;
        if (typeof areaRef === 'function') areaRef(el);
        else if (areaRef) areaRef.current = el;
      }}
      onMouseDown={(e) => {
        const target = e.target as HTMLElement;
        if (target.closest('.word-popup')) return;
        close();
        if (!on || e.button !== 0 || target.closest('button, a, select, input, textarea, summary')) return;
        cleanup.current?.();
        // The button may be let go outside the column. The selection is complete only after the event.
        const up = () => {
          cleanup.current?.();
          window.setTimeout(show, 0);
        };
        cleanup.current = () => {
          window.removeEventListener('mouseup', up);
          cleanup.current = null;
        };
        window.addEventListener('mouseup', up);
      }}
    >
      {children}
      {open &&
        (open.word ? (
          <WordPopup word={open.text} context={open.around} source={open.source} pos={open.pos} onClose={close} />
        ) : (
          <PassagePopup text={open.text} source={open.source} pos={open.pos} onClose={close} />
        ))}
    </div>
  );
}
