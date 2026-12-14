import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fromInvertedIndex, fromJats, sameTitle } from './references.ts';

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
