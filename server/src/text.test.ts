import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { writeJson } from './jsonFile.ts';
import { decodeText, readTextFile, toLF, usesCRLF, writeTextFile } from './text.ts';

const tmp = mkdtempSync(join(tmpdir(), 'syntex-text-'));
after(() => rmSync(tmp, { recursive: true, force: true }));
const trash = () => (existsSync(join(tmp, '.syntex', 'trash')) ? readdirSync(join(tmp, '.syntex', 'trash')) : []);

/** "şeğİı çöü" as an old Turkish Windows editor saves it */
const WINDOWS_1254 = Buffer.from([0xfe, 0x65, 0xf0, 0xdd, 0xfd, 0x20, 0xe7, 0xf6, 0xfc]);

test('text files: UTF-8, Windows-1254 and UTF-16 are read', () => {
  assert.equal(decodeText(Buffer.from('şeğİı çöü', 'utf8')), 'şeğİı çöü');
  assert.equal(decodeText(WINDOWS_1254), 'şeğİı çöü');
  assert.equal(decodeText(Buffer.from('\ufeffşeker', 'utf16le')), 'şeker');
  assert.equal(decodeText(Buffer.from('\ufeffşeker', 'utf16le').swap16()), 'şeker');
  assert.equal(decodeText(Buffer.alloc(0)), '');
});

test('text files: line ends', () => {
  assert.equal(toLF('a\r\nb\rc\n'), 'a\nb\nc\n');
  assert.ok(usesCRLF('a\r\nb\r\nc\n'));
  assert.ok(!usesCRLF('a\nb\nc\r\n'));
  assert.ok(!usesCRLF('no line end'));
});

test('text files: a save keeps the line ends, and the original of a file that wasn\'t UTF-8', async () => {
  writeFileSync(join(tmp, 'win.tex'), 'one\r\ntwo\r\n');
  assert.equal(await readTextFile(join(tmp, 'win.tex')), 'one\ntwo\n');
  writeTextFile(tmp, 'win.tex', 'one\ntwo\nşeker\n');
  assert.equal(readFileSync(join(tmp, 'win.tex'), 'utf8'), 'one\r\ntwo\r\nşeker\r\n');
  writeTextFile(tmp, 'sections/new.tex', 'a\nb\n');
  assert.equal(readFileSync(join(tmp, 'sections', 'new.tex'), 'utf8'), 'a\nb\n');
  assert.deepEqual(trash(), []);

  mkdirSync(join(tmp, 'old'));
  writeFileSync(join(tmp, 'old', 'tr.tex'), WINDOWS_1254);
  writeTextFile(tmp, 'old/tr.tex', 'şeğİı çöü!');
  assert.equal(readFileSync(join(tmp, 'old', 'tr.tex'), 'utf8'), 'şeğİı çöü!');
  assert.equal(trash().length, 1);
  assert.match(trash()[0], /_old__tr\.tex$/);
  assert.deepEqual(readFileSync(join(tmp, '.syntex', 'trash', trash()[0])), WINDOWS_1254);
  writeTextFile(tmp, 'old/tr.tex', 'again');
  assert.equal(trash().length, 1, 'only the first time');
});

test('settings files: written whole, many at once; one that can\'t be read is kept', async () => {
  const file = join(tmp, 'config', 'links.json');
  await Promise.all([1, 2, 3, 4, 5, 6].map((n) => writeJson(file, { n })));
  assert.ok(JSON.parse(readFileSync(file, 'utf8')).n > 0);
  assert.deepEqual(readdirSync(join(tmp, 'config')), ['links.json'], 'no temporary files left');
  writeFileSync(file, '{ "projects": { "Tez": "D:\\Tez" }'); // edited by hand, not quite right
  await writeJson(file, { projects: {} });
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { projects: {} });
  assert.match(readFileSync(`${file}.unreadable`, 'utf8'), /Tez/);
});
