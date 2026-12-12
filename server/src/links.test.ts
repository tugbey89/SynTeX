import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

// Environment variables must be set before the modules load (paths.ts reads them on import).
// realpathSync.native, like fs.realpath, gives Windows long names (runneradmin, not RUNNER~1).
const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'syntex-links-')));
process.env.SYNTEX_PROJECTS = join(root, 'projects');
process.env.SYNTEX_LINKS = join(root, 'config', 'links.json');
mkdirSync(join(root, 'projects', 'first-paper'), { recursive: true });
mkdirSync(join(root, 'outside', 'Paper (final version)'), { recursive: true });
mkdirSync(join(root, 'elsewhere', 'first-paper'), { recursive: true });
writeFileSync(join(root, 'outside', 'file.tex'), '');

const { linkFolder, listProjects, nameFromFolder, unlinkProject } = await import('./links.ts');
const { projectDir } = await import('./paths.ts');

test('folder names are made into valid project names', () => {
  assert.equal(nameFromFolder('/a/Paper (final version)'), 'Paper -final version');
  assert.equal(nameFromFolder('/a/.hidden'), 'hidden');
  assert.equal(nameFromFolder('/a/...'), 'folder');
  assert.equal(nameFromFolder('/a/Şekil çalışması'), 'Şekil çalışması');
});

test('an outside folder is added to the list and resolves like a project', async () => {
  const dir = join(root, 'outside', 'Paper (final version)');
  const name = await linkFolder(dir);
  assert.equal(name, 'Paper -final version');
  assert.equal(projectDir(name), dir);
  assert.equal(await linkFolder(dir + '/'), name, 'the same folder is not added twice');
  const list = await listProjects();
  assert.deepEqual(
    list.map((p) => [p.name, p.linked]),
    [
      ['first-paper', false],
      ['Paper -final version', true],
    ],
  );
  const saved = JSON.parse(readFileSync(process.env.SYNTEX_LINKS!, 'utf8'));
  assert.equal(saved.projects[name], dir);
});

test('name clashes get a number; folders in the projects folder are not linked', async () => {
  assert.equal(await linkFolder(join(root, 'elsewhere', 'first-paper')), 'first-paper-2');
  assert.equal(await linkFolder(join(root, 'projects', 'first-paper')), 'first-paper');
  assert.equal((await listProjects()).filter((p) => p.linked).length, 2);
});

test('invalid or too broad folders are rejected', async () => {
  await assert.rejects(linkFolder('relative/path'), /full path/);
  await assert.rejects(linkFolder(join(root, 'missing')), /not found/);
  await assert.rejects(linkFolder(join(root, 'outside', 'file.tex')), /isn't a folder/);
  await assert.rejects(linkFolder('/'), /too broad/);
  await assert.rejects(linkFolder(join(root, 'projects')), /projects folder itself/);
});

test('removing from the list leaves the folder alone', async () => {
  await unlinkProject('first-paper-2');
  assert.throws(() => projectDir('first-paper-2'), /not found/);
  assert.equal(projectDir('first-paper'), join(root, 'projects', 'first-paper'));
  await assert.rejects(unlinkProject('first-paper'), /isn't a folder added/);
});
