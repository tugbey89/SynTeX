import { DEFAULT_TARGET, isTargetLanguage, sameLanguage } from '../../shared/languages.ts';
import { WORD_RE } from '../../shared/pdfWords.ts';
import { getTranslationEmail } from './ai/client.ts';
import { HttpError } from './paths.ts';

/** MyMemory's daily limits: without an email address, and with one (the `de` parameter) */
const QUOTA_MESSAGE = "The free translation service's daily limit is used up. Ask AI instead, or try again tomorrow.";

export const FREE_LIMIT = { anonymous: 5000, withEmail: 50000 };

/** A MyMemory request URL; with the user's email, if they saved one, for the higher limit. */
async function myMemoryUrl(q: string, source: string | null, target: string): Promise<string> {
  const params = new URLSearchParams({ q, langpair: `${source ?? 'Autodetect'}|${target}` });
  const email = await getTranslationEmail();
  if (email) params.set('de', email);
  return `${dictionaryEndpoints.translate}?${params}`;
}

/**
 * The word popup over the PDF (Alt+double-click): an English definition from the Free Dictionary
 * API and translations from MyMemory. Both are free and need no key.
 */

/** The languages of a request: the text's own, when the caller could tell, and the one wanted. */
export interface Languages {
  source?: string | null;
  target?: string;
}

function checkLanguages({ source, target = DEFAULT_TARGET }: Languages): { source: string | null; target: string } {
  if (!isTargetLanguage(target)) throw new HttpError(400, 'Choose a language to translate into.');
  if (source && !/^[a-z]{2,3}(-[a-z]{2,4})?$/i.test(source)) throw new HttpError(400, 'Unknown source language.');
  return { source: source || null, target };
}

export interface WordSense {
  /** noun, verb … */
  pos: string;
  definitions: { text: string; example?: string }[];
  synonyms: string[];
}

export interface WordLookup {
  word: string;
  /** The dictionary form the definitions were found under, when it differs from the word ("annealed" → "anneal") */
  lemma: string | null;
  phonetic: string | null;
  english: WordSense[];
  /** The word's language: the caller's, or the one the translation service detected */
  source: string | null;
  /** Empty when the word is already in the target language */
  translations: string[];
  /** Why a part is empty: the service couldn't be reached or ran out of its daily quota */
  errors: { english?: string; translation?: string };
}

/** Overridable in tests. */
export const dictionaryEndpoints = {
  definitions: 'https://api.dictionaryapi.dev/api/v2/entries/en',
  translate: 'https://api.mymemory.translated.net/get',
};

const MAX_SENSES = 4;
const MAX_DEFINITIONS = 3;
const MAX_TRANSLATIONS = 6;

const TTL = 24 * 3600_000;
const MAX_CACHED = 1000;
const cache = new Map<string, { at: number; value: Promise<WordLookup> }>();

export function lookupWord(raw: string, languages: Languages = {}): Promise<WordLookup> {
  const word = raw.trim().replace(/’/g, "'");
  if (!WORD_RE.test(word) || word.length > 60) throw new HttpError(400, 'Not a word the dictionary can look up');
  const { source, target } = checkLanguages(languages);
  const id = `${source ?? ''}|${target}|${word.toLowerCase()}`;
  const hit = cache.get(id);
  if (hit && Date.now() - hit.at < TTL) return hit.value;
  const value = lookup(word, source, target);
  const entry = { at: Date.now(), value };
  cache.delete(id);
  cache.set(id, entry);
  if (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value!); // the oldest
  // A failed service is asked again next time rather than after a day
  value.then((r) => {
    if ((r.errors.english || r.errors.translation) && cache.get(id) === entry) cache.delete(id);
  }, () => {
    if (cache.get(id) === entry) cache.delete(id);
  });
  return value;
}

async function lookup(word: string, source: string | null, target: string): Promise<WordLookup> {
  // The definitions are of English words: a German "Band" isn't the English one
  const english = !source || sameLanguage(source, 'en');
  const [en, tr] = await Promise.all([
    (english ? englishFor(word) : Promise.resolve(null)).then(ok, fail),
    translateWord(word, source, target).then(ok, fail),
  ]);
  return {
    word,
    lemma: en.value?.lemma && en.value.lemma.toLowerCase() !== word.toLowerCase() ? en.value.lemma : null,
    phonetic: en.value?.phonetic ?? null,
    english: en.value?.senses ?? [],
    source: tr.value?.source ?? source,
    translations: tr.value?.translations ?? [],
    errors: { english: en.error, translation: tr.error },
  };
}

const ok = <T>(value: T) => ({ value, error: undefined });
const fail = (e: unknown) => ({ value: null, error: e instanceof Error ? e.message : String(e) });

async function getJson(url: string, service = 'The dictionary'): Promise<{ status: number; body: unknown }> {
  let res: Response;
  try {
    res = await fetch(url, { headers: { Accept: 'application/json', 'User-Agent': 'SynTeX' }, signal: AbortSignal.timeout(10_000) });
  } catch {
    throw new HttpError(502, `${service} couldn't be reached. Check the internet connection.`);
  }
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    /* not JSON */
  }
  return { status: res.status, body };
}

/**
 * Dictionary forms to try when a word isn't found as written: "layers" → "layer",
 * "studies" → "study", "annealing" → "anneal", "doped" → "dope"/"dop".
 */
export function lemmaCandidates(word: string): string[] {
  const w = word.toLowerCase();
  const out: string[] = [];
  const add = (s: string) => s.length >= 2 && s !== w && !out.includes(s) && out.push(s);
  if (w.endsWith('ies')) add(w.slice(0, -3) + 'y');
  if (w.endsWith('ied')) add(w.slice(0, -3) + 'y');
  if (/(?:s|x|z|ch|sh)es$/.test(w)) add(w.slice(0, -2));
  if (w.endsWith('s') && !w.endsWith('ss')) add(w.slice(0, -1));
  for (const suffix of ['ing', 'ed']) {
    if (!w.endsWith(suffix)) continue;
    const stem = w.slice(0, -suffix.length);
    if (/([b-df-hj-np-tv-z])\1$/.test(stem)) add(stem.slice(0, -1)); // "doped" ok, "mapped" → "map"
    add(stem);
    add(stem + 'e');
  }
  if (w.endsWith('ly')) add(w.slice(0, -2));
  return out.slice(0, 4);
}

interface FreeDictEntry {
  word?: string;
  phonetic?: string;
  phonetics?: { text?: string }[];
  meanings?: { partOfSpeech?: string; synonyms?: string[]; definitions?: { definition?: string; example?: string; synonyms?: string[] }[] }[];
}

async function englishFor(word: string): Promise<{ lemma: string; phonetic: string | null; senses: WordSense[] } | null> {
  for (const candidate of [word, ...lemmaCandidates(word)]) {
    const { status, body } = await getJson(`${dictionaryEndpoints.definitions}/${encodeURIComponent(candidate.toLowerCase())}`);
    if (status === 404) continue;
    if (status === 429) throw new Error('The English dictionary is busy. Try again in a minute.');
    if (status !== 200 || !Array.isArray(body)) throw new Error(`The English dictionary answered with HTTP ${status}.`);
    return parseFreeDictionary(candidate, body as FreeDictEntry[]);
  }
  return null;
}

export function parseFreeDictionary(word: string, entries: FreeDictEntry[]): { lemma: string; phonetic: string | null; senses: WordSense[] } {
  const byPos = new Map<string, WordSense>();
  let phonetic: string | null = null;
  for (const e of entries) {
    phonetic ??= e.phonetic || e.phonetics?.find((p) => p.text)?.text || null;
    for (const m of e.meanings ?? []) {
      const pos = m.partOfSpeech || '';
      let sense = byPos.get(pos);
      if (!sense) byPos.set(pos, (sense = { pos, definitions: [], synonyms: [] }));
      for (const d of m.definitions ?? []) {
        if (d.definition && sense.definitions.length < MAX_DEFINITIONS) {
          sense.definitions.push(d.example ? { text: d.definition, example: d.example } : { text: d.definition });
        }
        for (const s of d.synonyms ?? []) if (!sense.synonyms.includes(s)) sense.synonyms.push(s);
      }
      for (const s of m.synonyms ?? []) if (!sense.synonyms.includes(s)) sense.synonyms.push(s);
    }
  }
  const senses = [...byPos.values()]
    .filter((s) => s.definitions.length)
    .slice(0, MAX_SENSES)
    .map((s) => ({ ...s, synonyms: s.synonyms.slice(0, 6) }));
  return { lemma: entries[0]?.word || word, phonetic, senses };
}

interface MyMemoryAnswer {
  responseStatus?: number | string;
  responseDetails?: string;
  quotaFinished?: boolean;
  responseData?: { translatedText?: string; detectedLanguage?: string };
  matches?: { segment?: string; translation?: string }[];
}

/** MyMemory's refusal when the language it detected is the one to translate into */
const alreadyInTarget = (a: MyMemoryAnswer) => /TWO DISTINCT LANGUAGES/i.test(a.responseDetails ?? '');

async function translateWord(word: string, source: string | null, target: string): Promise<{ source: string | null; translations: string[] }> {
  if (source && sameLanguage(source, target)) return { source, translations: [] };
  const { status, body } = await getJson(await myMemoryUrl(word, source, target));
  const a = (body ?? {}) as MyMemoryAnswer;
  if (alreadyInTarget(a)) return { source: target, translations: [] };
  if (a.quotaFinished || status === 429 || Number(a.responseStatus) === 429) {
    throw new Error(QUOTA_MESSAGE);
  }
  if (status !== 200 || Number(a.responseStatus) !== 200) throw new Error(`The translation service answered with HTTP ${status}.`);
  return { source: source ?? a.responseData?.detectedLanguage ?? null, translations: parseMyMemory(word, a, target) };
}

/** The translations of the word itself: MyMemory also returns phrases that merely contain it. */
export function parseMyMemory(word: string, a: MyMemoryAnswer, target = DEFAULT_TARGET): string[] {
  const norm = (s: string) => s.replace(/ /g, ' ').trim().toLocaleLowerCase('en');
  // Some entries of the translation memory carry hyphenation marks ("wis~sen~schaft~lich")
  const trNorm = (s: string) => s.replace(/ /g, ' ').trim().replace(/~/g, '').replace(/[.!?;:,]+$/, '');
  // German nouns keep their capital
  const lower = (s: string) => (target === 'de' ? s : s.toLocaleLowerCase(target));
  const out: string[] = [];
  let unchanged = false;
  const add = (t?: string) => {
    if (!t) return;
    const s = trNorm(t);
    // "-wiss" is a piece of a word
    if (!s || s.startsWith('-') || /MYMEMORY WARNING/i.test(s)) return;
    if (norm(s) === norm(word)) {
      unchanged = true;
      return;
    }
    if (!out.some((x) => x.toLocaleLowerCase(target) === s.toLocaleLowerCase(target))) out.push(lower(s));
  };
  add(a.responseData?.translatedText);
  for (const m of a.matches ?? []) if (m.segment && norm(m.segment) === norm(word)) add(m.translation);
  // The same word in both languages ("transition" in French)
  if (!out.length && unchanged) out.push(word);
  return out.slice(0, MAX_TRANSLATIONS);
}

/** Longest selection the free service translates; longer ones are for the AI. */
export const MAX_FREE_TEXT = 3000;
/** MyMemory takes at most 500 bytes a request */
const CHUNK_BYTES = 450;

/**
 * Splits text into pieces of at most CHUNK_BYTES, at sentence ends where it can, else after a
 * comma or a space.
 */
export function chunkText(text: string): string[] {
  const bytes = (s: string) => Buffer.byteLength(s, 'utf8');
  const pieces: string[] = [];
  for (const sentence of text.split(/(?<=[.!?])\s+/)) {
    let rest = sentence;
    while (bytes(rest) > CHUNK_BYTES) {
      let cut = rest.slice(0, CHUNK_BYTES);
      while (bytes(cut) > CHUNK_BYTES) cut = cut.slice(0, -1);
      // Avoid splitting a UTF-16 surrogate pair at the chunk boundary.
      if (cut.length > 1) {
        const last = cut.charCodeAt(cut.length - 1);
        if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1);
      }
      const at = Math.max(cut.lastIndexOf(', ') + 1, cut.lastIndexOf(' '));
      const piece = at > cut.length / 3 ? rest.slice(0, at) : cut;
      pieces.push(piece.trim());
      rest = rest.slice(piece.length).trim();
    }
    if (rest) pieces.push(rest);
  }
  // Put short sentences back together, so there are fewer requests
  const out: string[] = [];
  for (const p of pieces) {
    const last = out.at(-1);
    if (last !== undefined && bytes(`${last} ${p}`) <= CHUNK_BYTES) out[out.length - 1] = `${last} ${p}`;
    else out.push(p);
  }
  return out;
}

export interface PassageTranslation {
  /** The passage's language: the caller's, or the one the service detected */
  source: string | null;
  /** Null when the passage is already in the target language */
  translation: string | null;
}

/** A selected passage in the target language, from MyMemory. */
export async function translatePassage(raw: string, languages: Languages = {}): Promise<PassageTranslation> {
  const { target, ...given } = checkLanguages(languages);
  let source = given.source;
  const text = raw.replace(/\s+/g, ' ').trim();
  if (!text) throw new HttpError(400, 'Select some text first.');
  if (text.length > MAX_FREE_TEXT) {
    throw new HttpError(413, 'The selection is too long for the free translation; select less, or ask AI instead.');
  }
  if (source && sameLanguage(source, target)) return { source, translation: null };
  const out: string[] = [];
  for (const piece of chunkText(text)) {
    const { status, body } = await getJson(await myMemoryUrl(piece, source, target), 'The translation service');
    const a = (body ?? {}) as MyMemoryAnswer;
    if (alreadyInTarget(a)) return { source: target, translation: null };
    if (a.quotaFinished || status === 429 || Number(a.responseStatus) === 429) {
      throw new HttpError(429, QUOTA_MESSAGE);
    }
    const t = a.responseData?.translatedText?.trim();
    if (status !== 200 || Number(a.responseStatus) !== 200 || !t || /MYMEMORY WARNING/i.test(t)) {
      throw new HttpError(502, a.responseDetails || `The translation service answered with HTTP ${status}.`);
    }
    // The first piece's language holds for the rest
    source ??= a.responseData?.detectedLanguage ?? null;
    out.push(t);
  }
  // Chinese and Japanese put no space between sentences
  return { source, translation: out.join(/^(zh|ja)/.test(target) ? '' : ' ') };
}
