import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

// Environment variables must be set before the modules load (paths.ts reads them on import).
const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'syntex-projects-')));
process.env.SYNTEX_PROJECTS = join(root, 'projects');
process.env.SYNTEX_LINKS = join(root, 'config', 'links.json');
after(() => rmSync(root, { recursive: true, force: true }));

const put = (path: string, content = '') => {
  assert.ok(path.startsWith(root));
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, content);
};
put(join(root, 'projects', 'alpha', 'main.tex'), 'A');
put(join(root, 'projects', 'alpha', '.syntex', 'config.json'), '{"main":"main.tex"}');
put(join(root, 'projects', 'alpha', '.syntex', 'gdrive.json'), '{}');
put(join(root, 'projects', 'alpha', '.syntex', 'build', 'main.pdf'), 'pdf');
put(join(root, 'projects', 'alpha', '.syntex', 'history', 'x'), 'old');
put(join(root, 'projects', 'alpha', 'figures', 'a.png'), 'png');
put(join(root, 'outside', 'Thesis', 'thesis.tex'), 'T');

const { linkFolder } = await import('./links.ts');
const { MENU_FILE, RECENT_FILE, duplicateProject, hideFromMenu, listProjectSummaries, markOpened, renameProject, trashProject } = await import('./projects.ts');

test('the Projects screen: summaries, opening order, rename, duplicate, remove', async () => {
  assert.ok(RECENT_FILE.startsWith(root));
  const thesis = await linkFolder(join(root, 'outside', 'Thesis'));
  let list = await listProjectSummaries();
  const alpha = list.find((p) => p.name === 'alpha')!;
  assert.equal(alpha.drive, true);
  assert.ok(alpha.modified! > 0);
  assert.equal(alpha.opened, undefined);

  await markOpened(thesis);
  list = await listProjectSummaries();
  assert.ok(list.find((p) => p.name === thesis)!.opened! > 0);

  // Duplicate: a fresh, unshared copy without build output or history
  await duplicateProject('alpha', 'alpha copy');
  const copy = join(root, 'projects', 'alpha copy');
  assert.equal(readFileSync(join(copy, 'main.tex'), 'utf8'), 'A');
  assert.ok(existsSync(join(copy, 'figures', 'a.png')));
  assert.ok(existsSync(join(copy, '.syntex', 'config.json')));
  assert.ok(!existsSync(join(copy, '.syntex', 'gdrive.json')));
  assert.ok(!existsSync(join(copy, '.syntex', 'build')));
  assert.ok(!existsSync(join(copy, '.syntex', 'history')));
  await assert.rejects(duplicateProject('alpha', 'alpha copy'), /already exists/);
  await assert.rejects(duplicateProject('alpha', 'bad/name'), /Project names/);

  // Rename: on disk for the projects folder, only in the list for an outside folder
  await renameProject('alpha copy', 'beta');
  assert.ok(existsSync(join(root, 'projects', 'beta', 'main.tex')));
  await renameProject(thesis, 'My thesis');
  assert.ok(existsSync(join(root, 'outside', 'Thesis', 'thesis.tex')));
  list = await listProjectSummaries();
  assert.deepEqual(list.map((p) => p.name).sort(), ['My thesis', 'alpha', 'beta']);
  assert.ok(list.find((p) => p.name === 'My thesis')!.opened! > 0, 'the opening time follows the new name');
  await assert.rejects(renameProject('beta', 'alpha'), /already exists/);
  // Only the case of the letters: the same folder on Windows and macOS
  await renameProject('beta', 'Beta');
  assert.ok(readdirSync(join(root, 'projects')).includes('Beta'));
  await renameProject('Beta', 'beta');
  await assert.rejects(renameProject('beta', 'My thesis'), /already exists/, 'an outside folder has that name');

  // Remove: the projects folder's project goes to .trash; the outside folder stays where it is
  const r = await trashProject('beta');
  assert.match(r.trashedTo!, /^\.trash\/beta /);
  assert.ok(!existsSync(join(root, 'projects', 'beta')));
  assert.equal(readdirSync(join(root, 'projects', '.trash')).length, 1);
  await trashProject('My thesis');
  assert.ok(existsSync(join(root, 'outside', 'Thesis', 'thesis.tex')));
  assert.deepEqual((await listProjectSummaries()).map((p) => p.name), ['alpha']);
});

test('the project menu can be cleared without touching the projects; opening one puts it back', async () => {
  assert.ok(MENU_FILE.startsWith(root));
  put(join(root, 'projects', 'gamma', 'main.tex'), 'G');
  put(join(root, 'projects', 'delta', 'main.tex'), 'D');
  const inMenu = async () => (await listProjectSummaries()).filter((p) => p.inMenu).map((p) => p.name).sort();
  assert.deepEqual(await inMenu(), ['alpha', 'delta', 'gamma']);
  await hideFromMenu(['gamma', 'delta', 'no such project']);
  assert.deepEqual(await inMenu(), ['alpha']);
  assert.ok(existsSync(join(root, 'projects', 'gamma', 'main.tex')), 'nothing deleted');
  assert.deepEqual(JSON.parse(readFileSync(MENU_FILE, 'utf8')).hidden, ['delta', 'gamma']);

  await markOpened('gamma');
  assert.deepEqual(await inMenu(), ['alpha', 'gamma']);
  // A renamed project stays off the menu; a removed one is forgotten.
  await renameProject('delta', 'epsilon');
  assert.deepEqual(await inMenu(), ['alpha', 'gamma']);
  await trashProject('epsilon');
  assert.deepEqual(JSON.parse(readFileSync(MENU_FILE, 'utf8')).hidden, []);
});

test('security: path traversal, symlink escape, and ancestor folder link are blocked', async () => {
  const { safeJoin } = await import('./paths.ts');

  // Path traversal in renameProject / trashProject must be rejected without touching outside/
  await assert.rejects(renameProject('../outside', 'hijacked'));
  await assert.rejects(trashProject('../outside'));
  assert.ok(existsSync(join(root, 'outside', 'Thesis', 'thesis.tex')));

  // Linking an ancestor of PROJECTS_DIR must be rejected
  await assert.rejects(linkFolder(root));

  // Symlinks pointing outside the project directory (existing and dangling) must be blocked by safeJoin
  const projDir = join(root, 'projects', 'alpha');
  const outsideFile = join(root, 'outside', 'secret.txt');
  writeFileSync(outsideFile, 'secret');
  if (process.platform !== 'win32') {
    symlinkSync(outsideFile, join(projDir, 'escape-link.tex'));
    symlinkSync(join(root, 'outside', 'does-not-exist.tex'), join(projDir, 'dangling-link.tex'));
    assert.throws(() => safeJoin(projDir, 'escape-link.tex'), /escapes|outside/i);
    assert.throws(() => safeJoin(projDir, 'dangling-link.tex'), /escapes|outside/i);
  }
});
