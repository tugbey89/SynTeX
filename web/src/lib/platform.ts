/** Running on a Mac (desktop app or browser), where shortcuts use ⌘ instead of Ctrl. */
export const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/**
 * Shortcut hints as written on this computer: "Ctrl+S" stays as is on Windows and Linux and becomes
 * "⌘S" on a Mac ("Alt+" becomes "⌥"). Ctrl+` (terminal) is Ctrl on a Mac too, so it's kept.
 */
export function keys(text: string): string {
  return IS_MAC ? text.replace(/\bCtrl\+(?!`)/g, '⌘').replace(/\bShift\+/g, '⇧').replace(/\bAlt\+/g, '⌥') : text;
}
