import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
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
    assert.deepEqual(await readdir(join(dir, '.syntex', 'history')), ['sec__paper.tex']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
