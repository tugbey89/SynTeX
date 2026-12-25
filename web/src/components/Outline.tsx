import { useEffect, useRef, useState } from 'react';
import type { OutlineItem } from '../lib/outline';
import { IS_MAC, keys } from '../lib/platform';
import { Icon } from './Icon';

interface Props {
  items: OutlineItem[];
  /** The heading the editor's cursor is under, highlighted */
  current: OutlineItem | null;
  onOpen(item: OutlineItem): void;
  onShowInPdf(item: OutlineItem): void;
  /** No compiled PDF yet: Ctrl+click can't go there */
  pdfReady: boolean;
}

const HEIGHT_KEY = 'syntex.outlineHeight';
const OPEN_KEY = 'syntex.outlineOpen';

/** The document's headings, at the bottom of the files column. */
export function Outline({ items, current, onOpen, onShowInPdf, pdfReady }: Props) {
  const [open, setOpen] = useState(() => localStorage.getItem(OPEN_KEY) !== '0');
  const [height, setHeight] = useState(() => Number(localStorage.getItem(HEIGHT_KEY)) || 220);
  const list = useRef<HTMLUListElement>(null);
  const dragCleanup = useRef<(() => void) | null>(null);
  useEffect(() => () => dragCleanup.current?.(), []);

  // Keep the highlighted heading in view as the cursor moves.
  useEffect(() => {
    list.current?.querySelector('li.current')?.scrollIntoView({ block: 'nearest' });
  }, [current]);

  const toggle = () =>
    setOpen((o) => {
      localStorage.setItem(OPEN_KEY, o ? '0' : '1');
      return !o;
    });

  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    dragCleanup.current?.();
    const startY = e.clientY;
    const startH = height;
    const column = (e.currentTarget as HTMLElement).closest('.sidebar') as HTMLElement | null;
    const max = Math.max(120, (column?.clientHeight ?? 600) - 120);
    let h = startH;
    const move = (ev: MouseEvent) => {
      h = Math.min(max, Math.max(60, startH + startY - ev.clientY));
      setHeight(h);
    };
    const cleanup = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      window.removeEventListener('blur', up);
      document.body.classList.remove('dragging-row');
      dragCleanup.current = null;
    };
    const up = () => {
      cleanup();
      localStorage.setItem(HEIGHT_KEY, String(Math.round(h)));
    };
    dragCleanup.current = cleanup;
    document.body.classList.add('dragging-row');
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
    window.addEventListener('blur', up);
  };

  const top = items.length ? Math.min(...items.map((i) => i.level)) : 0;
  const hint = pdfReady
    ? keys('Click: go to the heading in the source. Ctrl+click: show it in the PDF.')
    : 'Click: go to the heading in the source.';

  return (
    <section className={`outline${open ? '' : ' closed'}`} style={open ? { height } : undefined}>
      {open && <div className="outline-resize" onMouseDown={startResize} title="Drag to resize" />}
      <div className="sidebar-title outline-title" onClick={toggle} title={open ? 'Hide the outline' : 'Show the outline'}>
        <Icon name="chevron" size={12} className={`outline-chevron${open ? '' : ' shut'}`} />
        <span className="grow">Outline</span>
        {items.length > 0 && <span className="count">{items.length}</span>}
      </div>
      {open &&
        (items.length ? (
          <ul className="outline-list" ref={list} title={hint}>
            {items.map((item, i) => (
              <li
                key={`${item.file}:${item.line}:${i}`}
                className={`lvl-${item.level}${item === current ? ' current' : ''}`}
                style={{ paddingLeft: 14 + (item.level - top) * 12 }}
                onClick={(e) => {
                  if ((IS_MAC ? e.metaKey : e.ctrlKey) && pdfReady) onShowInPdf(item);
                  else onOpen(item);
                }}
              >
                <span className="outline-text">{item.title}</span>
              </li>
            ))}
          </ul>
        ) : (
          <div className="outline-empty muted">No headings (\section, \subsection…) in the document yet.</div>
        ))}
    </section>
  );
}
