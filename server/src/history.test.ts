import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { GAP_MS, keepOriginal, listVersions, moveHistory, readVersion, recordVersion } from './history.ts';

test('file history: original kept, saves merged within the gap, manual and restore versions kept', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'syntex-history-'));
  try {
    const full = join(dir, 'main.tex');
    await writeFile(full, 'v0');
    const t = 1_800_000_000_000;
    await keepOriginal(dir, 'main.tex', full, t);
    assert.equal(await recordVersion(dir, 'main.tex', 'v1', 'auto', t), `${t}-auto`);
    // Within the gap the auto version is updated, not added
    assert.equal(await recordVersion(dir, 'main.tex', 'v2', 'auto', t + 1000), `${t}-auto`);
    assert.equal(await recordVersion(dir, 'main.tex', 'v2', 'auto', t + 2000), null, 'unchanged text: no version');
    await recordVersion(dir, 'main.tex', 'v2', 'manual', t + 3000);
    // After a manual version a new auto version starts
    await recordVersion(dir, 'main.tex', 'v3', 'auto', t + 4000);
    await recordVersion(dir, 'main.tex', 'v4', 'auto', t + 4000 + GAP_MS);

    const v = await listVersions(dir, 'main.tex');
    assert.deepEqual(v.map((x) => x.kind), ['auto', 'auto', 'manual', 'auto', 'original']);
    assert.deepEqual(
      await Promise.all(v.map((x) => readVersion(dir, 'main.tex', x.id))),
      ['v4', 'v3', 'v2', 'v2', 'v0'],
    );
    await keepOriginal(dir, 'main.tex', full, t + 9e6);
    assert.equal((await listVersions(dir, 'main.tex')).length, 5, 'the original is only taken once');

    await assert.rejects(readVersion(dir, 'main.tex', '../config.json'), /Invalid version/);
    assert.equal(await recordVersion(dir, 'figure.png', 'x'), null, 'only text files');

    await moveHistory(dir, 'main.tex', 'sec/paper.tex');
    assert.equal((await listVersions(dir, 'sec/paper.tex')).length, 5);
    assert.deepEqual(await readdir(join(dir, '.syntex', 'history')), ['sec%2Fpaper.tex']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('file history: text written by another program is kept before SynTeX saves over it', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'syntex-history-'));
  try {
    const full = join(dir, 'main.tex');
    const t = 1_800_000_000_000;
    const save = async (text: string, at: number) => {
      await keepOriginal(dir, 'main.tex', full, at);
      await writeFile(full, text);
      await recordVersion(dir, 'main.tex', text, 'auto', at);
    };
    await save('one', t);
    await save('two', t + 1000);
    await writeFile(full, 'other program\r\n');
    await save('three', t + 2000);
    const texts = async () => Promise.all((await listVersions(dir, 'main.tex')).map((v) => readVersion(dir, 'main.tex', v.id)));
    assert.deepEqual(await texts(), ['three', 'other program\n', 'two']);
    // Text a version has already isn't kept again
    await writeFile(full, 'two');
    await save('four', t + 3000);
    assert.deepEqual(await texts(), ['four', 'other program\n', 'two']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('file history: "a/b.tex" and "a__b.tex" keep separate histories; old folder names are renamed', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'syntex-history-'));
  try {
    await recordVersion(dir, 'a/b.tex', 'nested', 'manual', 1_800_000_000_000);
    await recordVersion(dir, 'a__b.tex', 'flat', 'manual', 1_800_000_000_000);
    const read = async (rel: string) => Promise.all((await listVersions(dir, rel)).map((v) => readVersion(dir, rel, v.id)));
    assert.deepEqual(await read('a/b.tex'), ['nested']);
    assert.deepEqual(await read('a__b.tex'), ['flat']);

    // A history folder named the earlier way ("sec__intro.tex") is found and renamed
    const old = join(dir, '.syntex', 'history', 'sec__intro.tex');
    await mkdir(old, { recursive: true });
    await writeFile(join(old, '1800000000000-manual'), 'kept');
    assert.deepEqual(await read('sec/intro.tex'), ['kept']);
    assert.ok((await readdir(join(dir, '.syntex', 'history'))).includes('sec%2Fintro.tex'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
