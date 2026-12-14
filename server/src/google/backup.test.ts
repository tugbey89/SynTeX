import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import type { FakeGoogle } from './fake-google.ts';

// Everything happens in a temporary folder and against a fake Google; nothing real is touched.
// The modules are imported only after the environment is set: paths.ts reads it on import.
const tmp = mkdtempSync(join(tmpdir(), 'syntex-backup-'));
process.env.SYNTEX_PROJECTS = join(tmp, 'projects');
process.env.SYNTEX_LINKS = join(tmp, 'links.json');
process.env.SYNTEX_GOOGLE_TOKEN_FILE = join(tmp, 'google.json');
process.env.SYNTEX_GDRIVE_BACKUP_FILE = join(tmp, 'gdrive-backup.json');
process.env.SYNTEX_GOOGLE_CLIENT_ID = '123456-test.apps.googleusercontent.com';

let fake: FakeGoogle;
let sync: typeof import('./sync.ts');
let backup: typeof import('./backup.ts');
const project = (name: string) => join(tmp, 'projects', name);

const put = (dir: string, rel: string, content: string) => {
  assert.ok(dir.startsWith(tmp), 'tests only write inside their temporary folder');
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), content);
};

before(async () => {
  const { startFakeGoogle } = await import('./fake-google.ts');
  fake = await startFakeGoogle();
  process.env.SYNTEX_GOOGLE_TEST_BASE = fake.url;
  writeFileSync(
    process.env.SYNTEX_GOOGLE_TOKEN_FILE!,
    JSON.stringify({ refreshToken: 'r', accessToken: 'test-token', expiresAt: Date.now() + 3600_000, sub: 'u1', email: 'a@example.com', name: 'Ayşe' }),
  );
  sync = await import('./sync.ts');
  backup = await import('./backup.ts');
  const { PROJECTS_DIR } = await import('../paths.ts');
  assert.equal(PROJECTS_DIR, join(tmp, 'projects'), 'tests must not touch the real projects folder');
  put(project('alpha'), 'main.tex', '\\documentclass{article}\n\\begin{document}\nAlfa.\n\\end{document}\n');
  put(project('beta'), 'main.tex', 'Beta.\n');
});

after(async () => {
  sync.stopAllEngines();
  backup.stopBackup();
  await fake.close();
  rmSync(tmp, { recursive: true, force: true });
});

test('off by default: nothing is uploaded', async () => {
  await backup.runBackup(true);
  assert.equal(fake.byName('SynTeX – alpha'), undefined);
  const s = await backup.backupStatus();
  assert.equal(s.auto, false);
  assert.equal(s.notInDrive, 2);
});

test('turning it on copies every project to its own Drive folder', async () => {
  await backup.setAutoBackup(true);
  await backup.runBackup(false);
  for (const name of ['alpha', 'beta']) {
    assert.ok(fake.byName(`SynTeX – ${name}`), `${name} has a Drive folder`);
    assert.ok(sync.readState(project(name)), `${name} is linked`);
  }
  assert.equal(fake.byName('main.tex') !== undefined, true);
  const s = await backup.backupStatus();
  assert.equal(s.notInDrive, 0);
  assert.deepEqual(s.problems, []);
});

test('Drive projects are listed, with the local name of those already here', async () => {
  const list = await backup.driveProjects();
  assert.deepEqual(
    list.map((p) => [p.name, p.local]),
    [
      ['alpha', 'alpha'],
      ['beta', 'beta'],
    ],
  );
});

test('a project that isn\'t open is synced in the background, without showing its owner as present', async () => {
  const before = fake.requests.length;
  put(project('alpha'), 'main.tex', '\\documentclass{article}\n\\begin{document}\nAlfa, değişti.\n\\end{document}\n');
  await backup.runBackup(false);
  const doc = [...fake.files.values()].find((f) => f.name === 'main.tex' && f.text?.includes('Alfa'));
  assert.match(doc!.text!, /Alfa, değişti\./);
  const folderId = sync.readState(project('alpha'))!.folderId;
  const presenceWrites = fake.requests.slice(before).filter((r) => r === `PATCH /drive/v3/files/${folderId}`);
  assert.deepEqual(presenceWrites, [], 'no presence written for a background sync');
});

test('a new project is added on the next run; one stopped on purpose is left alone', async () => {
  put(project('gamma'), 'main.tex', 'Gama.\n');
  await sync.unlinkDrive(project('beta'));
  await backup.skipFolder(project('beta'));
  await backup.runBackup(false);
  assert.ok(sync.readState(project('gamma')));
  assert.equal(sync.readState(project('beta')), null);
  assert.equal((await backup.backupStatus()).notInDrive, 0, 'a skipped project doesn\'t count');
});

test('a copy whose name is in Drive already isn\'t uploaded a second time', async () => {
  // "beta" is still in Drive (unlinked above); a fresh copy of it appears here under that name.
  await backup.unskipFolder(project('beta'));
  const folders = () => [...fake.files.values()].filter((f) => f.name === 'SynTeX – beta' && !f.trashed).length;
  assert.equal(folders(), 1);
  await backup.runBackup(true);
  assert.equal(folders(), 1);
  assert.equal(sync.readState(project('beta')), null);
  const s = await backup.backupStatus();
  assert.deepEqual(
    s.problems.map((p) => [p.name, p.inDrive]),
    [['beta', true]],
  );
});

test('flushAllEngines sends pending changes of running projects', async () => {
  const e = sync.engineFor(project('gamma'))!;
  put(project('gamma'), 'main.tex', 'Gama, son hâli.\n');
  await sync.flushAllEngines(5000);
  e.stop();
  const doc = [...fake.files.values()].find((f) => f.name === 'main.tex' && f.text?.startsWith('Gama'));
  assert.equal(doc!.text, 'Gama, son hâli.\n');
  assert.ok(existsSync(join(project('gamma'), '.syntex', 'gdrive.json')));
});
