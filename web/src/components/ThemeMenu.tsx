import { useEffect, useRef, useState } from 'react';
import { ACCENTS, THEMES, applyTheme, isDark, loadTheme, type ThemeChoice } from '../lib/theme';
import { Icon } from './Icon';

/** Palette button in the top bar: interface theme and accent colour */
export function ThemeButton() {
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState<ThemeChoice>(loadTheme);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);

  const choose = (next: Partial<ThemeChoice>) =>
    setChoice((prev) => {
      const c = { ...prev, ...next };
      applyTheme(c); // the same choice each time, so running twice (development mode) is harmless
      return c;
    });
  const dark = isDark(choice.theme);

  return (
    <div className="theme-wrap" ref={box}>
      <button className={`tb-btn icon-only${open ? ' on' : ''}`} onClick={() => setOpen((o) => !o)} title="Colours: theme and accent" aria-expanded={open}>
        <Icon name="palette" size={17} />
      </button>
      {open && (
        <div className="theme-menu" role="dialog" aria-label="Colours">
          <div className="theme-menu-h">Theme</div>
          <div className="theme-cards">
            {THEMES.map((t) => (
              <button
                key={t.id}
                className={`theme-card${choice.theme === t.id ? ' active' : ''}`}
                onClick={() => choose({ theme: t.id })}
                title={t.hint}
              >
                <span
                  className={`theme-preview${t.id === 'system' ? ' split' : ''}`}
                  style={{ background: t.swatch[0], ['--p' as string]: t.swatch[1], ['--t' as string]: t.swatch[2] }}
                >
                  <i />
                  <i />
                  <i />
                </span>
                <span className="theme-name">
                  {t.name}
                  {choice.theme === t.id && <Icon name="check" size={13} />}
                </span>
              </button>
            ))}
          </div>
          <div className="theme-menu-h">Accent colour</div>
          <div className="accent-row">
            {ACCENTS.map((a) => (
              <button
                key={a.id}
                className={`accent-dot${choice.accent === a.id ? ' active' : ''}`}
                style={{ background: dark ? a.dark : a.light }}
                onClick={() => choose({ accent: a.id })}
                title={a.name}
                aria-label={a.name}
              >
                {choice.accent === a.id && <Icon name="check" size={13} />}
              </button>
            ))}
          </div>
          <p className="theme-note">Saved on this computer. The PDF pages stay white so you see them as printed.</p>
        </div>
      )}
    </div>
  );
}
