/**
 * The languages text on the PDF can be translated into, and telling which language a text is in.
 * Codes are the free translation service's (MyMemory).
 */

export const TARGET_LANGUAGES = [
  ['ar', 'Arabic'],
  ['bg', 'Bulgarian'],
  ['zh-CN', 'Chinese (Simplified)'],
  ['zh-TW', 'Chinese (Traditional)'],
  ['cs', 'Czech'],
  ['da', 'Danish'],
  ['nl', 'Dutch'],
  ['en', 'English'],
  ['fi', 'Finnish'],
  ['fr', 'French'],
  ['de', 'German'],
  ['el', 'Greek'],
  ['he', 'Hebrew'],
  ['hi', 'Hindi'],
  ['hu', 'Hungarian'],
  ['id', 'Indonesian'],
  ['it', 'Italian'],
  ['ja', 'Japanese'],
  ['ko', 'Korean'],
  ['fa', 'Persian'],
  ['pl', 'Polish'],
  ['pt', 'Portuguese'],
  ['ro', 'Romanian'],
  ['ru', 'Russian'],
  ['es', 'Spanish'],
  ['sv', 'Swedish'],
  ['tr', 'Turkish'],
  ['uk', 'Ukrainian'],
  ['vi', 'Vietnamese'],
] as const;

export const DEFAULT_TARGET = 'tr';

export const isTargetLanguage = (code: unknown): code is string => TARGET_LANGUAGES.some(([c]) => c === code);

/** A language's English name; the text's own language may be one that isn't offered as a target. */
export function languageName(code: string): string {
  const known = TARGET_LANGUAGES.find(([c]) => c === code);
  if (known) return known[1];
  try {
    return new Intl.DisplayNames(['en'], { type: 'language' }).of(code) ?? code;
  } catch {
    return code;
  }
}

/** "en-GB" is "en", but the two ways of writing Chinese are translated into each other. */
export function sameLanguage(a: string, b: string): boolean {
  const base = (s: string) => s.toLowerCase().split('-')[0];
  return a.toLowerCase() === b.toLowerCase() || (base(a) === base(b) && base(a) !== 'zh');
}

/** The most common short words, which nearly every sentence has */
const COMMON: Record<string, Set<string>> = Object.fromEntries(
  Object.entries({
    en: 'the of and in to a is are was were that this with for by as on at from be which we our it an can has have these not or',
    de: 'der die das und in den von zu mit ist im des dem für auf eine ein einer eines werden wird wurde wurden nicht sich auch als an bei nach durch oder sind wir',
    fr: 'le la les de des du et en un une est dans que qui pour par sur au aux avec sont nous ce cette ces pas ou plus été a se',
    es: 'el la los las de del y en un una es que por para con se su al como son más este esta estos fue no o lo entre',
    it: 'il lo la i gli le di del della dei delle e in un una è che per con si da al nel nella sono come più questo questa non o',
    pt: 'o a os as de do da dos das e em um uma é que para por com no na nos nas se ao como são mais foi não ou pela pelo',
    nl: 'de het een en van in is dat die op te met voor zijn aan door werd worden wordt bij niet ook als naar uit deze dit of',
    sv: 'och i att det som en är av för på med den till ett har inte om var från vid kan denna eller genom',
    da: 'og i at det som en er af for på med den til et har ikke om var fra ved kan denne eller blev',
    ro: 'și şi de la în a cu o un care pe din este sunt pentru prin mai al ale fost nu se că sau',
    pl: 'i w z na do się jest że to nie o od przez po oraz dla jak są ze które który został może lub tym',
    cs: 'a v na se je že s z do o k pro jsou byl byla by jako nebo při od ve to pomocí který které',
    tr: 've bir bu ile için olarak da de olan daha çok gibi ise veya göre en kadar sonra ancak hem her tarafından üzerinde arasında edilmiştir',
    id: 'yang dan di dari dengan untuk pada ini itu dalam adalah ke oleh tidak sebagai atau dapat telah',
  }).map(([code, words]) => [code, new Set(words.split(' '))]),
);

const letters = (text: string, re: RegExp) => text.match(re)?.length ?? 0;

/** Is the text mostly in another script (Cyrillic, Chinese …)? The common words say nothing then. */
const isOtherScript = (text: string) => letters(text, /\p{Script=Latin}/gu) * 2 < letters(text, /\p{L}/gu);

/** The language of a text of a sentence or so, from its common words; null when they don't settle it. */
export function detectLanguage(text: string): string | null {
  if (isOtherScript(text)) return null;
  // Normalize NFD combining marks and prevent Turkish 'İ'.toLowerCase() from producing 'i\u0307' (split by \p{L}+).
  const words = text.replace(/İ/g, 'i').normalize('NFC').toLowerCase().match(/\p{L}+/gu) ?? [];
  const scores = Object.entries(COMMON)
    .map(([code, common]) => ({ code, n: words.filter((w) => common.has(w)).length }))
    .sort((a, b) => b.n - a.n);
  const [best, next] = scores;
  return best.n >= 2 && best.n >= words.length * 0.15 && best.n >= next.n * 1.3 ? best.code : null;
}

/**
 * The language of text on a page: its own when that's clear, else the page's (a heading, a single
 * word). Null leaves it to the translation service.
 */
export function detectOnPage(text: string, page: string): string | null {
  return detectLanguage(text) ?? (isOtherScript(text) ? null : detectLanguage(page));
}
