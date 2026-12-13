import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { parseTectonicOutput, projectRelative } from './compiler.ts';
import { HttpError, checkNewPath, isInside, isPortableProjectName, isValidProjectName } from './paths.ts';

// These run on every platform; Windows paths are checked with node:path's win32 implementation.

test('compiler file names become project-relative "/" paths on Windows', () => {
  const proj = 'C:\\Users\\Ayse\\Documents\\SynTeX\\paper';
  const w = path.win32;
  assert.equal(projectRelative(proj, '.\\sections\\intro.tex', w), 'sections/intro.tex');
  assert.equal(projectRelative(proj, './main.tex', w), 'main.tex');
  assert.equal(projectRelative(proj, 'C:\\Users\\Ayse\\Documents\\SynTeX\\paper\\sections\\a.tex', w), 'sections/a.tex');
  // Drive letters and folder names differ only in case: still inside the project.
  assert.equal(projectRelative(proj, 'c:\\users\\ayse\\documents\\synTeX\\paper\\main.tex', w), 'main.tex');
  // Outside the project (a package file, another drive): keep the full path.
  assert.equal(projectRelative(proj, 'D:\\texlive\\article.cls', w), 'D:/texlive/article.cls');
  assert.equal(projectRelative('/home/a/paper', '/home/a/paper/sections/b.tex', path.posix), 'sections/b.tex');
});

test('Tectonic diagnostics with Windows paths and CRLF line ends', () => {
  const out = 'error: C:\\Users\\a\\paper\\main.tex:12: Undefined control sequence\r\nwarning: .\\sections\\intro.tex:3: Overfull \\hbox\r\n'
    .replace(/\r\n/g, '\n');
  const d = parseTectonicOutput(out);
  assert.equal(d.length, 2);
  assert.equal(d[0].file, 'C:\\Users\\a\\paper\\main.tex');
  assert.equal(d[0].line, 12);
  assert.equal(projectRelative('C:\\Users\\a\\paper', d[0].file!, path.win32), 'main.tex');
  assert.equal(d[1].file?.replace(/\\/g, '/').replace(/^\.\//, ''), 'sections/intro.tex');
});

test('new file names must also be valid on Windows', () => {
  for (const ok of ['main.tex', 'figures/fig 1.png', 'sections/intro.tex', 'Şekil-2.pdf', 'con-figure.tex']) {
    assert.doesNotThrow(() => checkNewPath(ok), ok);
  }
  for (const bad of ['a:b.tex', 'fig?.png', 'notes|old.tex', 'sections/intro.tex.', 'trailing /x.tex', 'CON', 'nul.txt', 'figures/COM1.png', 'x<y>.tex']) {
    assert.throws(() => checkNewPath(bad), HttpError, bad);
  }
});

test('new project names avoid names Windows can\'t create; existing ones still open', () => {
  assert.ok(isPortableProjectName('Paper 2026'));
  assert.ok(!isPortableProjectName('draft.'));
  assert.ok(!isPortableProjectName('aux'));
  assert.ok(!isPortableProjectName('PRN.tex'));
  assert.ok(isValidProjectName('draft.'), 'a folder already named like this can still be opened');
});

test('".gitignore" is not inside ".git" (conversion copies it)', () => {
  const root = path.resolve('/p');
  assert.ok(isInside(path.join(root, '.git', 'HEAD'), path.join(root, '.git')));
  assert.ok(isInside(path.join(root, '.git'), path.join(root, '.git')));
  assert.ok(!isInside(path.join(root, '.gitignore'), path.join(root, '.git')));
  assert.ok(!isInside(path.join(root, '.github', 'x.yml'), path.join(root, '.git')));
});

test('A bare location joins the message on the next lines; paths resolve next to the main file', async () => {
  const out = [
    'warning: sec/part:1: ',
    'warning: could not represent character "\u0017" (0x17) in font "lmroman10-regular"',
    'warning:   you may need to load the `fontspec` package',
    'warning: main.tex:4: ',
    'Missing character: There is no ^^W (U+0017) in font lmroman10-regular!',
    'warning: errors were issued by BibTeX, but were ignored',
  ].join('\n');
  const d = parseTectonicOutput(out);
  assert.equal(d.length, 3);
  assert.deepEqual([d[0].file, d[0].line], ['sec/part', 1]);
  assert.match(d[0].message, /^could not represent character .* you may need to load/);
  assert.deepEqual([d[1].file, d[1].line, d[1].message], ['main.tex', 4, 'Missing character: There is no ^^W (U+0017) in font lmroman10-regular']);
  assert.equal(d[2].file, null);

  const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const proj = mkdtempSync(path.join(tmpdir(), 'syntex-'));
  mkdirSync(path.join(proj, 'paper', 'sec'), { recursive: true });
  writeFileSync(path.join(proj, 'paper', 'main.tex'), '');
  writeFileSync(path.join(proj, 'paper', 'sec', 'part.tex'), '');
  const { resolveSourceFile } = await import('./compiler.ts');
  assert.equal(resolveSourceFile(proj, 'paper/main.tex', 'main.tex'), 'paper/main.tex');
  assert.equal(resolveSourceFile(proj, 'paper/main.tex', 'sec/part'), 'paper/sec/part.tex');
  assert.equal(resolveSourceFile(proj, 'paper/main.tex', 'paper/main.tex'), 'paper/main.tex');
  assert.equal(resolveSourceFile(proj, 'paper/main.tex', 'article.cls'), 'article.cls', 'files outside the project stay as they are');
});

test('BibTeX log: repeated entries get their .bib file and line', async () => {
  const { parseBibtexLog } = await import('./compiler.ts');
  const d = parseBibtexLog(
    [
      'Database file #3: Carbon_Nitrides.bib',
      'Repeated entry---line 68 of file Carbon_Nitrides.bib',
      ' : @article{ju2021',
      ' :                ,',
      "I'm skipping whatever remains of this entry",
      'Warning--jnrlst (dependency: not reversed) set 1',
      'Warning--I didn\'t find a database entry for "nokey"',
      '(There were 1 error messages)',
    ].join('\n'),
  );
  assert.equal(d.length, 2);
  assert.deepEqual([d[0].file, d[0].line], ['Carbon_Nitrides.bib', 68]);
  assert.match(d[0].message, /repeated entry "ju2021"/);
  assert.equal(d[1].file, null);
  assert.match(d[1].message, /didn't find a database entry for "nokey"/);
});
