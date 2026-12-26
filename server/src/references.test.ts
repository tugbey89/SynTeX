import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getOpenAlexKey, saveOpenAlexKey } from './ai/client.ts';
import { checkOpenAlexKey, fromInvertedIndex, fromJats, getJson, sameTitle } from './references.ts';

test('an OpenAlex inverted index reads back as text', () => {
  assert.equal(fromInvertedIndex({ the: [0, 3], heat: [1], beats: [2], cold: [4] }), 'the heat beats the cold');
});

test('a Crossref JATS abstract drops its teaser title and tags', () => {
  const xml = '<jats:title>Moving the heat aside</jats:title><jats:p>Thermal management &amp; devices.</jats:p>';
  assert.equal(fromJats(xml), 'Thermal management & devices.');
});

test('search results count only when the titles agree', () => {
  assert.ok(sameTitle('The {\\TeX}book', 'The TeXbook'));
  assert.ok(sameTitle('Unusual high thermal conductivity in boron arsenide bulk crystals', 'Unusual high thermal conductivity in boron arsenide bulk crystals.'));
  assert.ok(!sameTitle('Thermal conductivity of boron arsenide', 'Pressure dependence of boron nitride'));
});

test('the OpenAlex key: checked, saved, sent to OpenAlex only, and left out when it stopped working', async (t) => {
  const [settings, env, realFetch] = [process.env.SYNTEX_SETTINGS, process.env.OPENALEX_API_KEY, globalThis.fetch];
  t.after(() => {
    globalThis.fetch = realFetch;
    for (const [k, v] of [['SYNTEX_SETTINGS', settings], ['OPENALEX_API_KEY', env]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  process.env.SYNTEX_SETTINGS = join(mkdtempSync(join(tmpdir(), 'syntex-')), 'settings.json');
  delete process.env.OPENALEX_API_KEY;
  const asked: string[] = [];
  let works = 'good-key-1';
  globalThis.fetch = (async (url: string) => {
    asked.push(url);
    const key = new URL(url).searchParams.get('api_key');
    return new Response('{}', { status: key && key !== works ? 401 : 200 });
  }) as typeof fetch;

  assert.equal(await checkOpenAlexKey(' good-\nkey-1 '), 'good-key-1');
  await assert.rejects(checkOpenAlexKey('wrong-key-1'), /didn't accept this key/);
  await assert.rejects(checkOpenAlexKey('ab'), /doesn't look like/);

  process.env.OPENALEX_API_KEY = 'from-env-1';
  assert.deepEqual(await getOpenAlexKey(), { key: 'from-env-1', source: 'env' });
  await saveOpenAlexKey('good-key-1');
  assert.deepEqual(await getOpenAlexKey(), { key: 'good-key-1', source: 'settings' });

  asked.length = 0;
  await getJson('https://api.openalex.org/works?search=x');
  await getJson('https://api.crossref.org/works?rows=1');
  works = 'another';
  await getJson('https://api.openalex.org/works/W1');
  assert.deepEqual(asked, ['https://api.openalex.org/works?search=x&api_key=good-key-1', 'https://api.crossref.org/works?rows=1', 'https://api.openalex.org/works/W1?api_key=good-key-1', 'https://api.openalex.org/works/W1']);

  await saveOpenAlexKey(null);
  delete process.env.OPENALEX_API_KEY;
  assert.equal(await getOpenAlexKey(), null);
});
