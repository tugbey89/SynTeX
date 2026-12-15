import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { layoutGlyphs, wordAt, type TextRun } from '../../shared/pdfWords.ts';
import { dictionaryEndpoints, lemmaCandidates, lookupWord, parseMyMemory } from './dictionary.ts';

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
    assert.deepEqual(r.turkish, []);
    assert.match(r.errors.turkish ?? '', /daily limit/);
    assert.throws(() => lookupWord('MoS2'), /Not an English word/);
  } finally {
    Object.assign(dictionaryEndpoints, saved);
    server.close();
  }
});
