/**
 * Interface colours: a base theme (or the system's light/dark) and an accent colour. The theme is an
 * attribute on <html> with its colours in styles.css; the accents' colours are here. Everything that
 * uses the CSS variables follows (the editor too). The terminal needs actual colours and listens for
 * THEME_EVENT.
 */
export type ThemeId = 'system' | 'light' | 'paper' | 'mist' | 'sage' | 'blush' | 'dark' | 'midnight' | 'slate' | 'forest' | 'cocoa' | 'black';
export type AccentId =
  | 'indigo' | 'blue' | 'sky' | 'teal' | 'green' | 'olive' | 'amber'
  | 'orange' | 'red' | 'rose' | 'pink' | 'violet' | 'brown' | 'graphite';

/** `swatch`: the theme's --bg, --panel and --text in styles.css */
export const THEMES: { id: ThemeId; name: string; hint: string; dark?: true; swatch: [string, string, string] }[] = [
  { id: 'system', name: 'System', hint: "Light or dark, as your computer's setting", swatch: ['#ffffff', '#1e2128', '#8b93a3'] },
  { id: 'light', name: 'Light', hint: 'Clean and bright', swatch: ['#f4f5f8', '#ffffff', '#1d2330'] },
  { id: 'paper', name: 'Paper', hint: 'Warm, easy on the eyes for long writing', swatch: ['#efe8db', '#fbf7f0', '#2e2a24'] },
  { id: 'mist', name: 'Mist', hint: 'Cool, pale blue grey', swatch: ['#e6ecf2', '#f7fafc', '#1c2733'] },
  { id: 'sage', name: 'Sage', hint: 'Soft, restful green', swatch: ['#e3eae0', '#f6f9f3', '#212a20'] },
  { id: 'blush', name: 'Blush', hint: 'Soft, warm pink', swatch: ['#f3e6e6', '#fdf7f6', '#31232a'] },
  { id: 'dark', name: 'Dark', hint: 'Neutral dark grey', dark: true, swatch: ['#121418', '#1b1e24', '#e3e6ec'] },
  { id: 'midnight', name: 'Midnight', hint: 'Deep blue dark', dark: true, swatch: ['#0b1120', '#121a2c', '#dfe6f3'] },
  { id: 'slate', name: 'Slate', hint: 'Lighter blue grey, softer than the other dark ones', dark: true, swatch: ['#262b35', '#2e3440', '#e5e9f0'] },
  { id: 'forest', name: 'Forest', hint: 'Deep green dark', dark: true, swatch: ['#0e1612', '#15201a', '#e0eae2'] },
  { id: 'cocoa', name: 'Cocoa', hint: 'Warm brown dark, for the evening', dark: true, swatch: ['#191411', '#231c18', '#efe5da'] },
  { id: 'black', name: 'Black', hint: 'True black with the strongest contrast, for OLED screens', dark: true, swatch: ['#000000', '#0a0a0a', '#f2f2f2'] },
];

/** The shade of each accent on light and on dark themes; both are readable as text and under a button's label */
export const ACCENTS: { id: AccentId; name: string; light: string; dark: string }[] = [
  { id: 'indigo', name: 'Indigo', light: '#4f5bd5', dark: '#8f97ff' },
  { id: 'blue', name: 'Blue', light: '#2f6fd0', dark: '#6ea8ff' },
  { id: 'sky', name: 'Sky', light: '#0b789f', dark: '#56c5ee' },
  { id: 'teal', name: 'Teal', light: '#0c7772', dark: '#3cc7bd' },
  { id: 'green', name: 'Green', light: '#1a7a42', dark: '#4fcf86' },
  { id: 'olive', name: 'Olive', light: '#647411', dark: '#b9cc58' },
  { id: 'amber', name: 'Amber', light: '#a15706', dark: '#f0b445' },
  { id: 'orange', name: 'Orange', light: '#c2471a', dark: '#ff9560' },
  { id: 'red', name: 'Red', light: '#c4302f', dark: '#ff8079' },
  { id: 'rose', name: 'Rose', light: '#c4345f', dark: '#ff7fa3' },
  { id: 'pink', name: 'Pink', light: '#b3389b', dark: '#f28adf' },
  { id: 'violet', name: 'Violet', light: '#7c4dd8', dark: '#b18cff' },
  { id: 'brown', name: 'Brown', light: '#8a5a3b', dark: '#d3a582' },
  { id: 'graphite', name: 'Graphite', light: '#515c6b', dark: '#b3bdcb' },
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
  return !!THEMES.find((x) => x.id === t)?.dark;
};

export function applyTheme(choice: ThemeChoice, save = true) {
  const root = document.documentElement;
  const shown = resolvedTheme(choice.theme);
  const mode = isDark(choice.theme) ? 'dark' : 'light';
  root.dataset.theme = shown;
  root.dataset.mode = mode;
  root.style.setProperty('--accent', (ACCENTS.find((a) => a.id === choice.accent) ?? ACCENTS[0])[mode]);
  root.style.colorScheme = mode;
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
