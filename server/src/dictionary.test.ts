import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTranslationEmail } from './ai/client.ts';
import { detectLanguage, detectOnPage, sameLanguage } from '../../shared/languages.ts';
import { glyphNear, layoutGlyphs, selectRange, wordAt, type TextRun } from '../../shared/pdfWords.ts';
import { chunkText, dictionaryEndpoints, lemmaCandidates, lookupWord, parseMyMemory, translatePassage } from './dictionary.ts';

// Never touch the user's real settings file (read at each call)
process.env.SYNTEX_SETTINGS = join(mkdtempSync(join(tmpdir(), 'syntex-dict-')), 'settings.json');

const run = (str: string, x: number, y: number, eol = false): TextRun => ({ str, x, y, w: str.length * 5, h: 10, eol });

test('PDF words: the word under the point, its box and its sentence', () => {
  const glyphs = layoutGlyphs([
    run('The samples were', 0, 20),
    // pdf.js leaves out the space between runs; the gap stands for it
    run('annealed at 300 K. Then', 85, 20, true),
    run('they cooled.', 0, 34),
  ]);
  const hit = wordAt(glyphs, 85 + 2.5 * 5, 16);
  assert.equal(hit?.word, 'annealed');
  assert.equal(hit?.context, 'The samples were annealed at 300 K.');
  assert.equal(hit?.boxes.length, 1);
  assert.ok(Math.abs(hit!.boxes[0].x - 85) < 0.01 && Math.abs(hit!.boxes[0].w - 40) < 0.01);
  assert.equal(wordAt(glyphs, 0 + 1, 30)?.word, 'they');
  assert.equal(wordAt(glyphs, 85 + 13 * 5, 16), null, 'a number is no word');
  assert.equal(wordAt(glyphs, 300, 16), null, 'off the text');
  assert.equal(wordAt(glyphs, 85 + 2.5 * 5, 60), null, 'below the lines');
});

test('PDF words: a word hyphenated at a line break is joined, from either half', () => {
  const glyphs = layoutGlyphs([run('strong photolumi-', 0, 20, true), run('nescence of MoS2', 0, 34)]);
  const fromFirst = wordAt(glyphs, 7 * 5 + 2, 16);
  const fromSecond = wordAt(glyphs, 2, 30);
  assert.equal(fromFirst?.word, 'photoluminescence');
  assert.equal(fromSecond?.word, 'photoluminescence');
  assert.equal(fromFirst?.boxes.length, 2);
  assert.equal(fromFirst?.context, 'strong photoluminescence of MoS2');
});

test("PDF words: a possessive 's is dropped, a word split into two runs is one word", () => {
  const glyphs = layoutGlyphs([run("graphene's", 0, 20), run('con', 60, 20), run('ductivity', 75, 20)]);
  assert.equal(wordAt(glyphs, 2, 16)?.word, 'graphene');
  assert.equal(wordAt(glyphs, 80, 16)?.word, 'conductivity');
});

test('dictionary: inflected forms are tried as their dictionary forms', () => {
  assert.deepEqual(lemmaCandidates('studies').slice(0, 1), ['study']);
  assert.ok(lemmaCandidates('layers').includes('layer'));
  assert.ok(lemmaCandidates('annealing').includes('anneal'));
  assert.ok(lemmaCandidates('mapped').includes('map'));
  assert.ok(lemmaCandidates('doped').includes('dope'));
  assert.deepEqual(lemmaCandidates('glass'), []);
});

test('dictionary: only translations of the word itself, not of phrases containing it', () => {
  const tr = parseMyMemory('annealed', {
    responseData: { translatedText: 'tavlanmış' },
    matches: [
      { segment: 'annealed', translation: 'Tavlanmış' },
      { segment: 'Soft Annealed', translation: 'Yumuşak Tavlı' },
      { segment: 'Annealed', translation: 'tavlı.' },
    ],
  });
  assert.deepEqual(tr, ['tavlanmış', 'tavlı']);
  const de = parseMyMemory('scientific', { responseData: { translatedText: 'wis~sen~schaft~lich' }, matches: [{ segment: 'scientific', translation: '-wiss' }] }, 'de');
  assert.deepEqual(de, ['wissenschaftlich']);
  assert.deepEqual(parseMyMemory('transition', { responseData: { translatedText: 'Transition' } }, 'fr'), ['transition'], 'the same word in both languages');
});

test('dictionary: a lookup falls back to the dictionary form and reports a used-up quota', async () => {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '', 'http://x');
    res.setHeader('content-type', 'application/json');
    if (url.pathname.startsWith('/def/')) {
      const w = decodeURIComponent(url.pathname.slice(5));
      if (w !== 'anneal') return res.writeHead(404).end(JSON.stringify({ title: 'No Definitions Found' }));
      return res.end(JSON.stringify([{ word: 'anneal', phonetic: '/əˈniːl/', meanings: [{ partOfSpeech: 'verb', definitions: [{ definition: 'To heat and then cool slowly.' }] }] }]));
    }
    return res.end(JSON.stringify({ responseStatus: 429, quotaFinished: true, responseData: { translatedText: 'MYMEMORY WARNING' } }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const saved = { ...dictionaryEndpoints };
  dictionaryEndpoints.definitions = `${base}/def`;
  dictionaryEndpoints.translate = `${base}/tr`;
  try {
    const r = await lookupWord('Annealing');
    assert.equal(r.lemma, 'anneal');
    assert.equal(r.phonetic, '/əˈniːl/');
    assert.deepEqual(r.english, [{ pos: 'verb', definitions: [{ text: 'To heat and then cool slowly.' }], synonyms: [] }]);
    assert.deepEqual(r.translations, []);
    assert.match(r.errors.translation ?? '', /daily limit/);
    assert.throws(() => lookupWord('MoS2'), /Not a word/);
  } finally {
    Object.assign(dictionaryEndpoints, saved);
    server.close();
  }
});

test('PDF selection: a drag selects whole words across lines, one box per line', () => {
  const glyphs = layoutGlyphs([run('We report strong photolumi-', 0, 20, true), run('nescence in MoS2 layers.', 0, 34)]);
  // From inside "report" to inside "MoS2" on the next line
  const a = glyphNear(glyphs, 3 * 5 + 7, 16);
  const b = glyphNear(glyphs, 13 * 5 + 2, 30);
  const sel = selectRange(glyphs, b, a);
  assert.equal(sel?.text, 'report strong photoluminescence in MoS2');
  assert.equal(sel?.boxes.length, 2);
  // Beside the text, the nearest character of the line counts
  assert.equal(glyphs[glyphNear(glyphs, 500, 16)].ch, '-');
  assert.equal(glyphs[glyphNear(glyphs, 3, 26)].ch, 'n', 'between two lines: the closer one');
  assert.equal(selectRange(glyphs, -1, 3), null);
});

test('free translation: long text is sent in pieces of at most 450 bytes, at sentence ends', () => {
  const sentence = 'The samples were annealed at three hundred kelvin for two hours. ';
  const pieces = chunkText(sentence.repeat(20).trim());
  assert.ok(pieces.length > 1);
  assert.ok(pieces.every((p) => Buffer.byteLength(p) <= 450 && p.endsWith('hours.')));
  assert.equal(pieces.join(' '), sentence.repeat(20).trim());
  const long = Array.from({ length: 120 }, (_, i) => `word${i}`).join(' ');
  assert.ok(chunkText(long).every((p) => Buffer.byteLength(p) <= 450));
  assert.equal(chunkText(long).join(' '), long);
});

test('free translation: the pieces come back joined; a used-up quota is an error', async () => {
  let quota = true;
  const server = createServer((req, res) => {
    const q = new URL(req.url ?? '', 'http://x').searchParams.get('q') ?? '';
    res.setHeader('content-type', 'application/json');
    if (!quota) return res.end(JSON.stringify({ responseStatus: 429, quotaFinished: true, responseData: { translatedText: 'MYMEMORY WARNING' } }));
    res.end(JSON.stringify({ responseStatus: 200, responseData: { translatedText: `[${q.length}]` } }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const saved = { ...dictionaryEndpoints };
  dictionaryEndpoints.translate = `http://127.0.0.1:${(server.address() as AddressInfo).port}/tr`;
  try {
    const text = 'A short sentence. '.repeat(40);
    const r = await translatePassage(text);
    assert.match(r.translation ?? '', /^\[\d+\] \[\d+\]$/);
    await assert.rejects(translatePassage('   '), /Select some text/);
    await assert.rejects(translatePassage('x'.repeat(4000)), /too long/);
    quota = false;
    await assert.rejects(translatePassage('Hello there.'), /daily limit/);
  } finally {
    Object.assign(dictionaryEndpoints, saved);
    server.close();
  }
});

test('free translation: a saved email goes along for the higher limit, and can be removed', async () => {
  const seen: (string | null)[] = [];
  const server = createServer((req, res) => {
    seen.push(new URL(req.url ?? '', 'http://x').searchParams.get('de'));
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ responseStatus: 200, responseData: { translatedText: 'merhaba' } }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const saved = { ...dictionaryEndpoints };
  dictionaryEndpoints.translate = `http://127.0.0.1:${(server.address() as AddressInfo).port}/tr`;
  try {
    await translatePassage('Hello there.');
    assert.equal(await setTranslationEmail('  me@example.org '), 'me@example.org');
    await translatePassage('Hello again.');
    await assert.rejects(setTranslationEmail('not an email'), /isn't an email/);
    assert.equal(await setTranslationEmail(''), null);
    await translatePassage('Hello once more.');
    assert.deepEqual(seen, [null, 'me@example.org', null]);
  } finally {
    Object.assign(dictionaryEndpoints, saved);
    server.close();
  }
});

test('languages: told from the common words of a sentence, else from the page', () => {
  assert.equal(detectLanguage('The samples were annealed at 300 K and then cooled.'), 'en');
  assert.equal(detectLanguage('Die Proben wurden bei 300 K getempert und dann abgekühlt.'), 'de');
  assert.equal(detectLanguage('Örnekler 300 K sıcaklıkta tavlandı ve daha sonra yavaş bir şekilde soğutuldu.'), 'tr');
  assert.equal(detectLanguage('Les échantillons ont été refroidis dans un bain et les mesures sont répétées.'), 'fr');
  assert.equal(detectLanguage('Photoluminescence mapping'), null);
  assert.equal(detectLanguage('Образец охлаждали до комнатной температуры.'), null);
  const page = 'The samples were annealed at 300 K and then cooled. This is the result of the process.';
  assert.equal(detectOnPage('Photoluminescence mapping', page), 'en');
  assert.equal(detectOnPage('Образец охлаждали', page), null, 'another script is left to the service');
  assert.ok(sameLanguage('en-GB', 'en'));
  assert.ok(!sameLanguage('zh-CN', 'zh-TW'));
});

test('free translation: into the chosen language, from the detected one', async () => {
  const pairs: (string | null)[] = [];
  let definitions = 0;
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '', 'http://x');
    res.setHeader('content-type', 'application/json');
    if (url.pathname.startsWith('/def/')) {
      definitions++;
      return res.writeHead(404).end('{}');
    }
    const pair = url.searchParams.get('langpair') ?? '';
    pairs.push(pair);
    if (pair === 'Autodetect|en') {
      return res.end(JSON.stringify({ responseStatus: '403', responseDetails: 'PLEASE SELECT TWO DISTINCT LANGUAGES', responseData: { translatedText: 'PLEASE SELECT TWO DISTINCT LANGUAGES' } }));
    }
    res.end(JSON.stringify({ responseStatus: 200, responseData: { translatedText: 'Schicht', ...(pair.startsWith('Auto') && { detectedLanguage: 'en' }) } }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const saved = { ...dictionaryEndpoints };
  dictionaryEndpoints.definitions = `${base}/def`;
  dictionaryEndpoints.translate = `${base}/tr`;
  try {
    // Detected with the first piece, then kept
    const r = await translatePassage('A short sentence. '.repeat(40), { target: 'de' });
    assert.deepEqual(r, { source: 'en', translation: 'Schicht Schicht' });
    assert.deepEqual(pairs.splice(0), ['Autodetect|de', 'en|de']);
    // Already in the language asked for: known beforehand, or said by the service
    assert.deepEqual(await translatePassage('Hello there.', { source: 'en', target: 'en' }), { source: 'en', translation: null });
    assert.deepEqual(pairs.splice(0), []);
    assert.deepEqual(await translatePassage('Hello there.', { target: 'en' }), { source: 'en', translation: null });
    await assert.rejects(translatePassage('Hello there.', { target: 'xx' }), /Choose a language/);
    await assert.rejects(translatePassage('Hello there.', { source: 'a|b' }), /Unknown source/);

    const en = await lookupWord('layer', { source: 'en', target: 'de' });
    assert.deepEqual([en.source, en.translations], ['en', ['Schicht']], 'German nouns keep their capital');
    definitions = 0;
    const de = await lookupWord('Schicht', { source: 'de', target: 'tr' });
    assert.equal(de.source, 'de');
    assert.equal(definitions, 0, 'English definitions are for English words only');
  } finally {
    Object.assign(dictionaryEndpoints, saved);
    server.close();
  }
});
