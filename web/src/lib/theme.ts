/**
 * Interface colours: a base theme (light, paper, dark, midnight, or the system's light/dark) and an
 * accent colour. Both are set as attributes on <html>; styles.css holds the colours themselves, so
 * everything that uses the CSS variables follows (the editor too). The terminal needs actual colours
 * and listens for THEME_EVENT.
 */
export type ThemeId = 'system' | 'light' | 'paper' | 'dark' | 'midnight';
export type AccentId = 'indigo' | 'blue' | 'teal' | 'green' | 'violet' | 'rose' | 'amber';

export const THEMES: { id: ThemeId; name: string; hint: string; swatch: [string, string, string] }[] = [
  { id: 'system', name: 'System', hint: "Light or dark, as your computer's setting", swatch: ['#ffffff', '#1e2128', '#8b93a3'] },
  { id: 'light', name: 'Light', hint: 'Clean and bright', swatch: ['#f4f5f8', '#ffffff', '#1d2330'] },
  { id: 'paper', name: 'Paper', hint: 'Warm, easy on the eyes for long writing', swatch: ['#efe8db', '#fbf7f0', '#2e2a24'] },
  { id: 'dark', name: 'Dark', hint: 'Neutral dark grey', swatch: ['#121418', '#1b1e24', '#e3e6ec'] },
  { id: 'midnight', name: 'Midnight', hint: 'Deep blue dark', swatch: ['#0b1120', '#121a2c', '#dfe6f3'] },
];

/** Light-theme and dark-theme shade of each accent (styles.css has the same values) */
export const ACCENTS: { id: AccentId; name: string; light: string; dark: string }[] = [
  { id: 'indigo', name: 'Indigo', light: '#4f5bd5', dark: '#8f97ff' },
  { id: 'blue', name: 'Blue', light: '#2f6fd0', dark: '#6ea8ff' },
  { id: 'teal', name: 'Teal', light: '#0f8580', dark: '#3cc7bd' },
  { id: 'green', name: 'Green', light: '#1f8a4c', dark: '#4fcf86' },
  { id: 'violet', name: 'Violet', light: '#7c4dd8', dark: '#b18cff' },
  { id: 'rose', name: 'Rose', light: '#d23f6a', dark: '#ff7fa3' },
  { id: 'amber', name: 'Amber', light: '#b8650a', dark: '#f0b445' },
];

export interface ThemeChoice {
  theme: ThemeId;
  accent: AccentId;
}

export const THEME_EVENT = 'syntex-theme';
const KEY = 'syntex.theme';
const darkQuery = typeof window !== 'undefined' ? window.matchMedia('(prefers-color-scheme: dark)') : null;

export function loadTheme(): ThemeChoice {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<ThemeChoice>;
    return {
      theme: THEMES.some((t) => t.id === saved.theme) ? saved.theme! : 'light',
      accent: ACCENTS.some((a) => a.id === saved.accent) ? saved.accent! : 'indigo',
    };
  } catch {
    return { theme: 'light', accent: 'indigo' };
  }
}

/** The theme actually shown: "system" becomes light or dark */
export function resolvedTheme(theme: ThemeId): Exclude<ThemeId, 'system'> {
  return theme === 'system' ? (darkQuery?.matches ? 'dark' : 'light') : theme;
}

export const isDark = (theme: ThemeId) => {
  const t = resolvedTheme(theme);
  return t === 'dark' || t === 'midnight';
};

export function applyTheme(choice: ThemeChoice, save = true) {
  const root = document.documentElement;
  const shown = resolvedTheme(choice.theme);
  root.dataset.theme = shown;
  root.dataset.accent = choice.accent;
  root.style.colorScheme = isDark(choice.theme) ? 'dark' : 'light';
  if (save) localStorage.setItem(KEY, JSON.stringify(choice));
  window.dispatchEvent(new CustomEvent(THEME_EVENT, { detail: choice }));
}

/** Apply the saved choice at start-up, and follow the computer's setting while "System" is chosen. */
export function initTheme() {
  applyTheme(loadTheme(), false);
  darkQuery?.addEventListener('change', () => {
    const c = loadTheme();
    if (c.theme === 'system') applyTheme(c, false);
  });
}

/** Terminal colours for the current theme (xterm needs real colours, not CSS variables) */
export function terminalTheme() {
  const css = getComputedStyle(document.documentElement);
  const v = (name: string) => css.getPropertyValue(name).trim();
  const dark = document.documentElement.style.colorScheme === 'dark';
  const base = { background: v('--panel'), foreground: v('--text'), cursor: v('--text'), cursorAccent: v('--panel') };
  return dark
    ? {
        ...base,
        selectionBackground: '#3a4a6b',
        black: '#484f58', red: '#ff7b72', green: '#3fb950', yellow: '#d29922', blue: '#58a6ff', magenta: '#bc8cff', cyan: '#39c5cf', white: '#b1bac4',
        brightBlack: '#6e7681', brightRed: '#ffa198', brightGreen: '#56d364', brightYellow: '#e3b341', brightBlue: '#79c0ff', brightMagenta: '#d2a8ff', brightCyan: '#56d4dd', brightWhite: '#f0f6fc',
      }
    : {
        ...base,
        selectionBackground: '#b6d3ff',
        black: '#24292f', red: '#cf222e', green: '#116329', yellow: '#7d4e00', blue: '#0550ae', magenta: '#8250df', cyan: '#1b7c83', white: '#6e7781',
        brightBlack: '#57606a', brightRed: '#a40e26', brightGreen: '#1a7f37', brightYellow: '#633c01', brightBlue: '#218bff', brightMagenta: '#a475f9', brightCyan: '#3192aa', brightWhite: '#8c959f',
      };
}
