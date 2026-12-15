import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

// Where a converted copy goes. Everything happens in a temporary folder; paths.ts reads the
// environment on import, so the modules are imported after it's set. The real path, as linked
// folders are stored by it (macOS's temporary folder is behind a symlink, Windows's may be a short name).
const tmp = realpathSync.native(mkdtempSync(join(tmpdir(), 'syntex-convert-')));
process.env.SYNTEX_PROJECTS = join(tmp, 'projects');
process.env.SYNTEX_LINKS = join(tmp, 'links.json');

let convert: typeof import('./index.ts');
let links: typeof import('../links.ts');

const paper = '\\documentclass{article}\n\\title{T}\n\\author{A}\n\\begin{document}\n\\maketitle\n\\begin{abstract}\nAbs.\n\\end{abstract}\n\\section{Introduction}\nText.\n\\end{document}\n';
const outside = join(tmp, 'elsewhere', 'Paper');
const managed = join(tmp, 'projects', 'Inside');

before(async () => {
  convert = await import('./index.ts');
  links = await import('../links.ts');
  for (const dir of [outside, managed]) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'main.tex'), paper);
  }
});

after(() => rmSync(tmp, { recursive: true, force: true }));

test('a folder opened from elsewhere gets its converted copy next to it, added to the list', async () => {
  const name = await links.linkFolder(outside);
  const preview = await convert.previewConversion(name, outside, 'main.tex', 'draft', {});
  assert.equal(preview.outputExists, false);
  assert.match(preview.outputPath, /elsewhere[/\\]Paper-draft$/);

  const r = await convert.convertProject(name, outside, 'main.tex', 'draft', {}, false);
  const target = join(tmp, 'elsewhere', 'Paper-draft');
  assert.ok(existsSync(join(target, 'main.tex')));
  assert.ok(!existsSync(join(tmp, 'projects', 'Paper-draft')), 'nothing in the projects folder');
  const list = await links.listProjects();
  assert.equal(list.find((p) => p.name === r.project)?.path, target);

  // Again: it exists now; replacing moves the old copy to the projects folder's trash.
  assert.equal((await convert.previewConversion(name, outside, 'main.tex', 'draft', {})).outputExists, true);
  await assert.rejects(convert.convertProject(name, outside, 'main.tex', 'draft', {}, false), /already exists/);
  await convert.convertProject(name, outside, 'main.tex', 'draft', {}, true);
  assert.ok(existsSync(join(target, 'main.tex')));
  const linked = Object.values((JSON.parse(readFileSync(join(tmp, 'links.json'), 'utf8')) as { projects: Record<string, string> }).projects);
  assert.equal(linked.filter((p) => p === target).length, 1, 'listed once');
});

test('a project in the projects folder gets its copy there', async () => {
  const r = await convert.convertProject('Inside', managed, 'main.tex', 'draft', {}, false);
  assert.equal(r.project, 'Inside-draft');
  assert.ok(existsSync(join(tmp, 'projects', 'Inside-draft', 'main.tex')));
});

test('a new .tex file next to the main file, under the name given', async () => {
  const dir = join(tmp, 'elsewhere', 'Named');
  mkdirSync(join(dir, 'tex'), { recursive: true });
  writeFileSync(join(dir, 'tex', 'paper.tex'), paper);
  const preview = await convert.previewConversion('Named', dir, 'tex/paper.tex', 'draft', {});
  assert.equal(preview.outputFile, 'tex/paper-draft.tex');

  const r = await convert.convertInPlace(dir, 'tex/paper.tex', 'draft', {}, 'tex/benim', false);
  assert.equal(r.file, 'tex/benim.tex');
  assert.match(readFileSync(join(dir, 'tex', 'benim.tex'), 'utf8'), /\\documentclass/);
  assert.equal(readFileSync(join(dir, 'tex', 'paper.tex'), 'utf8'), paper, 'source unchanged');
  assert.ok(!existsSync(join(tmp, 'elsewhere', 'Named-draft')), 'no folder copy');

  await assert.rejects(convert.convertInPlace(dir, 'tex/paper.tex', 'draft', {}, 'tex/benim.tex', false), /already exists/);
  await convert.convertInPlace(dir, 'tex/paper.tex', 'draft', {}, 'tex/benim.tex', true);
  await assert.rejects(convert.convertInPlace(dir, 'tex/paper.tex', 'draft', {}, 'tex/paper', true), /main file/);
  await assert.rejects(convert.convertInPlace(dir, 'tex/paper.tex', 'draft', {}, '../outside.tex', false));
});

test('an empty main file gets the journal skeleton and an empty references.bib', async () => {
  const dir = join(tmp, 'elsewhere', 'Empty');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'main.tex'), '  \n');

  const preview = await convert.previewConversion('Empty', dir, 'main.tex', 'acs-nano', {});
  assert.equal(preview.draft.title, 'Title');
  assert.ok(preview.notes.some((n) => /main file was empty/.test(n)));
  assert.ok(!existsSync(join(dir, 'references.bib')), 'the preview writes nothing');

  await convert.convertInPlace(dir, 'main.tex', 'acs-nano', {}, undefined, false);
  const tex = readFileSync(join(dir, 'main.tex'), 'utf8');
  assert.match(tex, /\\documentclass\[journal=ancac3,manuscript=article\]\{achemso\}/);
  assert.match(tex, /\\section\{Results and Discussion\}/);
  assert.match(tex, /\\bibliography\{references\}/);
  assert.ok(existsSync(join(dir, 'references.bib')));

  // A project copy gets its own references.bib; a .bib already next to the main file is used instead
  const withBib = join(tmp, 'elsewhere', 'EmptyBib');
  mkdirSync(withBib, { recursive: true });
  writeFileSync(join(withBib, 'main.tex'), '');
  writeFileSync(join(withBib, 'refs.bib'), '@article{k, title={X}}\n');
  await convert.convertProject('EmptyBib', withBib, 'main.tex', 'draft', {}, false);
  const copy = join(tmp, 'elsewhere', 'EmptyBib-draft');
  assert.match(readFileSync(join(copy, 'main.tex'), 'utf8'), /\\bibliography\{refs\}/);
  assert.ok(!existsSync(join(copy, 'references.bib')));
  assert.equal(readFileSync(join(withBib, 'main.tex'), 'utf8'), '', 'source unchanged');

  const plain = join(tmp, 'elsewhere', 'EmptyCopy');
  mkdirSync(plain, { recursive: true });
  writeFileSync(join(plain, 'main.tex'), '');
  await convert.convertProject('EmptyCopy', plain, 'main.tex', 'prb', {}, false);
  assert.ok(existsSync(join(tmp, 'elsewhere', 'EmptyCopy-prb', 'references.bib')));
  assert.ok(!existsSync(join(plain, 'references.bib')), 'nothing added to the source');
});

test('a main file with text but no document environment is still refused', async () => {
  const dir = join(tmp, 'elsewhere', 'Notes');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'main.tex'), 'Some notes.\n');
  await assert.rejects(convert.previewConversion('Notes', dir, 'main.tex', 'draft', {}), /No \\begin\{document\}/);
  await assert.rejects(convert.convertInPlace(dir, 'main.tex', 'draft', {}, undefined, false), /No \\begin\{document\}/);
  assert.equal(readFileSync(join(dir, 'main.tex'), 'utf8'), 'Some notes.\n');
});

test('overwriting the main file keeps the old text in its history', async () => {
  const dir = join(tmp, 'elsewhere', 'Over');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'main.tex'), paper);
  const r = await convert.convertInPlace(dir, 'main.tex', 'draft', {}, undefined, false);
  assert.equal(r.file, 'main.tex');
  const now = readFileSync(join(dir, 'main.tex'), 'utf8');
  assert.notEqual(now, paper);
  const { listVersions, readVersion } = await import('../history.ts');
  const versions = await listVersions(dir, 'main.tex');
  const before = versions.find((v) => v.kind === 'original' || v.kind === 'convert');
  assert.ok(before, 'a version before the conversion');
  assert.equal(await readVersion(dir, 'main.tex', before.id), paper);
  assert.equal(await readVersion(dir, 'main.tex', versions[0].id), now, 'newest is the converted text');
});
