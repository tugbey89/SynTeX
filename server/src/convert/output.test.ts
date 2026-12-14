import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

// Where a converted copy goes. Everything happens in a temporary folder; paths.ts reads the
// environment on import, so the modules are imported after it's set.
const tmp = mkdtempSync(join(tmpdir(), 'syntex-convert-'));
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
