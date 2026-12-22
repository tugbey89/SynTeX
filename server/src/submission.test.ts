import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { inflateRawSync } from 'node:zlib';
import { citations, commands, maskSource, stripComments } from '../../shared/latexText.ts';
import { flatten } from '../../shared/project.ts';
import { buildPackage } from './submission.ts';
import { makeZip } from './zip.ts';

const root = mkdtempSync(join(tmpdir(), 'syntex-submission-'));
after(() => rmSync(root, { recursive: true, force: true }));

function project(name: string, files: Record<string, string>) {
  const dir = join(root, name);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return { dir, paths: Object.keys(files).filter((p) => !p.startsWith('.')) };
}

test('comments are stripped, but not \\%, URLs or verbatim text', () => {
  assert.equal(stripComments('a 50\\% b % secret\n% whole line\nc\n'), 'a 50\\% b %\nc\n');
  assert.equal(stripComments('\\url{https://a.org/b%20c} x'), '\\url{https://a.org/b%20c} x');
  assert.equal(stripComments('\\begin{verbatim}\n% kept\n\\end{verbatim}\n'), '\\begin{verbatim}\n% kept\n\\end{verbatim}\n');
  assert.equal(stripComments('\\\\% note\nb'), '\\\\%\nb');
  assert.equal(stripComments('a\n\\begin{comment}\nold\n\\end{comment}\nb'), 'a\nb');
});

test('commands and citations are found with their places', () => {
  const t = maskSource('x \\citep[see][p.~2]{a, b} % \\cite{c}\n\\nocite{*}');
  assert.deepEqual(citations(t).map((c) => [c.key, c.silent]), [['a', false], ['b', false], ['*', true]]);
  const [c] = commands('\\section*{A {b} c}', ['section']);
  assert.equal(c.args[0].body, 'A {b} c');
});

test('\\input and \\include go into one file; \\endinput ends only that file', () => {
  const files: Record<string, string> = {
    'main.tex': '\\input{a}\n\\include{sec/b}\nend',
    'a.tex': 'A\\endinput\nnot this',
    'sec/b.tex': 'B % \\input{never}\n',
  };
  const r = flatten('main.tex', (p) => files[p] ?? null);
  assert.equal(r.text, 'A\n\\clearpage\nB % \\input{never}\n\\clearpage\nend');
  assert.deepEqual(r.inlined, ['a.tex', 'sec/b.tex']);
});

test('the package holds only what the paper uses, and problems are reported', () => {
  const { dir, paths } = project('paper', {
    'main.tex': [
      '\\documentclass{mycls}', '\\usepackage{graphicx,mypkg}', '\\graphicspath{{figures/}}', '\\begin{document}',
      '\\input{intro}', '\\includegraphics{plot}', '\\includegraphics{Missing}', '\\includegraphics{photo.png}',
      '\\ref{sec:nowhere}', '\\bibliography{refs}', '\\end{document}',
    ].join('\n'),
    'intro.tex': '\\label{x} text \\cite{known,unknown} % private note\n\\label{x}',
    'mycls.cls': '\\RequirePackage{helper}',
    'helper.sty': '', 'mypkg.sty': '', 'unused.sty': '',
    'figures/plot.pdf': 'p', 'figures/Photo.png': 'q', 'figures/old.png': 'r',
    'refs.bib': '@article{known, title={T}}', 'old.bib': '',
    '.syntex/build/main.bbl': '\\begin{thebibliography}{1}\\end{thebibliography}',
  });
  const p = buildPackage(dir, 'paper', 'main.tex', paths, { oneFile: true, stripComments: true });
  assert.deepEqual(p.files.map((f) => f.name).sort(), ['figures/Photo.png', 'figures/plot.pdf', 'helper.sty', 'main.bbl', 'main.tex', 'mycls.cls', 'mypkg.sty', 'refs.bib']);
  const main = p.data.find((f) => f.name === 'main.tex')!.data.toString();
  assert.ok(main.includes('\\cite{known,unknown}') && !main.includes('private note') && !main.includes('\\input'));
  const errors = p.checks.filter((c) => c.level === 'error').map((c) => c.message).join('\n');
  assert.match(errors, /Missing isn't in the project/);
  assert.match(errors, /photo\.png: the file is called figures\/Photo\.png/);
  assert.match(errors, /unknown/);
  assert.match(errors, /sec:nowhere/);
  assert.ok(p.checks.some((c) => /label x is used twice/.test(c.message)));
  assert.ok(p.checks.some((c) => /Left out/.test(c.message) && /old\.png/.test(c.message)));
  assert.equal(p.zip, 'paper-submission.zip');

  const inline = buildPackage(dir, 'paper', 'main.tex', paths, { oneFile: true, inlineBib: true });
  assert.ok(!inline.files.some((f) => /\.(bib|bbl)$/.test(f.name)));
  assert.ok(inline.data[0].data.toString().includes('\\begin{thebibliography}'));
});

test('a document in a folder is packed from that folder', () => {
  const { dir, paths } = project('nested', { 'paper/ms.tex': '\\documentclass{article}\\begin{document}\\includegraphics{fig/a}\\end{document}', 'paper/fig/a.png': 'x' });
  const p = buildPackage(dir, 'nested', 'paper/ms.tex', paths, {});
  assert.deepEqual(p.files.map((f) => f.name), ['ms.tex', 'fig/a.png']);
  assert.equal(p.zip, 'ms-submission.zip');
});

test('fontspec is reported only outside an engine test', () => {
  const doc = (pre: string) => `\\documentclass{article}${pre}\\begin{document}x\\end{document}`;
  const { dir, paths } = project('fonts', { 'a.tex': doc('\\usepackage{fontspec}'), 'b.tex': doc('\\usepackage{iftex}\\ifXeTeX\\usepackage{fontspec}\\fi') });
  const about = (main: string) => buildPackage(dir, 'fonts', main, paths, {}).checks.some((c) => /fontspec/.test(c.message));
  assert.equal(about('a.tex'), true);
  assert.equal(about('b.tex'), false);
});

test('a zip can be read back', () => {
  const data = Buffer.from('hello '.repeat(100));
  const zip = makeZip([{ name: 'ş/a.txt', data }, { name: 'b.bin', data: Buffer.from([1, 2, 3]) }]);
  const end = zip.length - 22;
  assert.equal(zip.readUInt32LE(end), 0x06054b50);
  assert.equal(zip.readUInt16LE(end + 10), 2);
  const nameLength = zip.readUInt16LE(26);
  assert.equal(zip.subarray(30, 30 + nameLength).toString(), 'ş/a.txt');
  const size = zip.readUInt32LE(18);
  assert.deepEqual(inflateRawSync(zip.subarray(30 + nameLength, 30 + nameLength + size)), data);
});
