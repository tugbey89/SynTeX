import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import type { FakeGoogle } from './fake-google.ts';

// Everything happens in a temporary folder and against a fake Google; nothing real is touched.
// The modules are imported only after the environment is set: paths.ts reads it on import.
const tmp = mkdtempSync(join(tmpdir(), 'syntex-gdrive-'));
process.env.SYNTEX_PROJECTS = join(tmp, 'projects');
process.env.SYNTEX_LINKS = join(tmp, 'links.json');
process.env.SYNTEX_GOOGLE_TOKEN_FILE = join(tmp, 'google.json');
process.env.SYNTEX_GOOGLE_CLIENT_ID = '123456-test.apps.googleusercontent.com';

let fake: FakeGoogle;
let sync: typeof import('./sync.ts');
const A = join(tmp, 'projects', 'paper');
let B = '';

const put = (dir: string, rel: string, content: string | Buffer) => {
  assert.ok(dir.startsWith(tmp), 'tests only write inside their temporary folder');
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), content);
};
const get = (dir: string, rel: string) => readFileSync(join(dir, rel), 'utf8');
const engines = new Map<string, import('./sync.ts').SyncEngine>();
const engine = (dir: string) => {
  let e = engines.get(dir);
  if (!e) {
    e = new sync.SyncEngine(dir, sync.readState(dir)!);
    engines.set(dir, e);
  }
  return e;
};
const docText = (name: string) => fake.byName(name)!.text;

before(async () => {
  const { startFakeGoogle } = await import('./fake-google.ts');
  fake = await startFakeGoogle();
  process.env.SYNTEX_GOOGLE_TEST_BASE = fake.url;
  writeFileSync(
    process.env.SYNTEX_GOOGLE_TOKEN_FILE!,
    JSON.stringify({ refreshToken: 'r', accessToken: 'test-token', expiresAt: Date.now() + 3600_000, sub: 'u1', email: 'a@example.com', name: 'Ayşe' }),
  );
  sync = await import('./sync.ts');
  const { PROJECTS_DIR } = await import('../paths.ts');
  assert.equal(PROJECTS_DIR, join(tmp, 'projects'), 'tests must not touch the real projects folder');
  put(A, 'main.tex', '\\documentclass{article}\n\\begin{document}\nGiriş metni.\n\\input{sections/intro}\n\\end{document}\n');
  put(A, 'refs.bib', '@article{a, title={A}}\n');
  put(A, 'sections/intro.tex', 'Birinci satır.\nİkinci satır.\nÜçüncü satır.\n');
  put(A, 'figures/fig.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));
  put(A, 'notes.txt', 'windows\r\nline ends\r\n');
  put(A, '.syntex/history/keep', 'not synced');
});

after(async () => {
  await fake.close();
  rmSync(tmp, { recursive: true, force: true });
});

test('sharing uploads text files as Docs, others as files, folders as folders', async () => {
  const r = await sync.shareProject('paper', A, 'main.tex');
  assert.match(r.folderUrl, /^https:\/\/drive\.google\.com\/drive\/folders\//);
  const root = fake.byName('SynTeX – paper')!;
  assert.equal(root.mimeType, 'application/vnd.google-apps.folder');
  assert.equal(docText('main.tex'), get(A, 'main.tex'));
  assert.equal(docText('intro.tex'), 'Birinci satır.\nİkinci satır.\nÜçüncü satır.\n');
  assert.equal(docText('notes.txt'), 'windows\nline ends\n');
  assert.equal(fake.byName('intro.tex')!.parents[0], fake.byName('sections')!.id);
  assert.deepEqual([...fake.byName('fig.png')!.data!], [0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  assert.ok(fake.byName('.syntex-presence'));
  const manifest = JSON.parse(fake.byName('.syntex-project.json')!.data!.toString());
  assert.equal(manifest.main, 'main.tex');
  assert.equal(manifest.files['sections/intro.tex'], fake.byName('intro.tex')!.id);
  assert.ok(![...fake.files.values()].some((f) => f.name === 'keep' || f.name === '.syntex'), '.syntex/ stays local');
  await assert.rejects(sync.shareProject('paper', A, 'main.tex'), /already shared/);
});

test('joining downloads the project into a new project and sets the main file', async () => {
  const name = await sync.joinProject(fake.byName('SynTeX – paper')!.id);
  assert.equal(name, 'paper-2');
  B = join(tmp, 'projects', name);
  for (const f of ['main.tex', 'refs.bib', 'sections/intro.tex']) assert.equal(get(B, f), get(A, f));
  assert.equal(get(B, 'notes.txt'), 'windows\nline ends\n');
  assert.deepEqual([...readFileSync(join(B, 'figures/fig.png'))], [0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  assert.equal(JSON.parse(get(B, '.syntex/config.json')).main, 'main.tex');
  assert.ok(sync.isLinkedToDrive(B));
  // A folder link works as well as an id
  assert.equal(sync.parseFolderId(`https://drive.google.com/drive/folders/${fake.byName('SynTeX – paper')!.id}?usp=sharing`), fake.byName('SynTeX – paper')!.id);
});

test('a local edit reaches the Doc as a small edit, then the other copy', async () => {
  const before = fake.requests.length;
  put(A, 'sections/intro.tex', 'Birinci satır.\nİkinci satır, değişti.\nÜçüncü satır.\n');
  await engine(A).flush();
  assert.equal(docText('intro.tex'), 'Birinci satır.\nİkinci satır, değişti.\nÜçüncü satır.\n');
  assert.ok(fake.requests.slice(before).some((r) => r.endsWith(':batchUpdate')));
  await engine(B).flush();
  assert.equal(get(B, 'sections/intro.tex'), 'Birinci satır.\nİkinci satır, değişti.\nÜçüncü satır.\n');
  // CRLF line ends stay as they were in A's copy
  fake.editDoc(fake.byName('notes.txt')!.id, 'windows\nline ends\nadded on Drive\n');
  await engine(A).flush();
  assert.equal(get(A, 'notes.txt'), 'windows\r\nline ends\r\nadded on Drive\r\n');
});

test('edits made at the same time in both copies are merged', async () => {
  put(A, 'sections/intro.tex', 'Birinci satır (A).\nİkinci satır, değişti.\nÜçüncü satır.\n');
  put(B, 'sections/intro.tex', 'Birinci satır.\nİkinci satır, değişti.\nÜçüncü satır (B).\n');
  await engine(A).flush();
  await engine(B).flush();
  await engine(A).flush();
  const both = 'Birinci satır (A).\nİkinci satır, değişti.\nÜçüncü satır (B).\n';
  assert.equal(docText('intro.tex'), both);
  assert.equal(get(A, 'sections/intro.tex'), both);
  assert.equal(get(B, 'sections/intro.tex'), both);
});

test('typographic characters typed in Google Docs are reported, not changed', async () => {
  const id = fake.byName('main.tex')!.id;
  fake.editDoc(id, docText('main.tex')!.replace('Giriş metni.', 'Giriş \u201cmetni\u201d\u2026'));
  await engine(A).flush();
  assert.match(get(A, 'main.tex'), /Giriş \u201cmetni\u201d\u2026/);
  const n = engine(A).getStatus().notices!.find((x) => x.path === 'main.tex');
  assert.match(n!.text, /typographic quotes.*line 3/);
});

test('when Google refuses an old revision, the merge is done here and no version is lost', async () => {
  const id = fake.byName('refs.bib')!.id;
  fake.maxRevisionAge = 0;
  put(A, 'refs.bib', '@article{a, title={Local title}}\n');
  fake.editDoc(id, '@article{a, title={Remote title}}\n@book{b}\n');
  await engine(A).flush();
  fake.maxRevisionAge = 50;
  // Local text kept where both changed; the other side's addition merged in
  assert.equal(get(A, 'refs.bib'), '@article{a, title={Local title}}\n@book{b}\n');
  assert.equal(docText('refs.bib'), get(A, 'refs.bib'));
  const versions = readdirSync(join(A, '.syntex', 'history', 'refs.bib'));
  const conflict = versions.find((v) => v.endsWith('-conflict'))!;
  assert.match(readFileSync(join(A, '.syntex', 'history', 'refs.bib', conflict), 'utf8'), /Remote title/);
  assert.ok(engine(A).getStatus().notices!.some((n) => /sync conflict/.test(n.text)));
});

test('renames, new files, deletions and figures travel both ways', async () => {
  const docId = fake.byName('intro.tex')!.id;
  renameSync(join(A, 'sections/intro.tex'), join(A, 'sections/introduction.tex'));
  put(B, 'sections/method.tex', 'Yöntem.\n');
  put(A, 'figures/fig.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 9, 9]));
  await engine(A).flush();
  await engine(B).flush();
  await engine(A).flush();
  // Rename kept the same Doc
  assert.equal(fake.files.get(docId)!.name, 'introduction.tex');
  assert.ok(!existsSync(join(B, 'sections/intro.tex')));
  assert.equal(get(B, 'sections/introduction.tex'), get(A, 'sections/introduction.tex'));
  assert.equal(get(A, 'sections/method.tex'), 'Yöntem.\n');
  assert.deepEqual([...readFileSync(join(B, 'figures/fig.png'))], [0x89, 0x50, 0x4e, 0x47, 9, 9]);

  rmSync(join(B, 'refs.bib'));
  await engine(B).flush();
  assert.ok([...fake.files.values()].find((f) => f.name === 'refs.bib')!.trashed, 'trashed on Drive, not deleted');
  await engine(A).flush();
  assert.ok(!existsSync(join(A, 'refs.bib')));
  assert.ok(readdirSync(join(A, '.syntex', 'trash')).some((n) => n.endsWith('refs.bib')), 'local copy kept in .syntex/trash');
  const manifest = JSON.parse(fake.byName('.syntex-project.json')!.data!.toString());
  assert.ok(manifest.files['sections/method.tex']);
  assert.ok(!manifest.files['refs.bib']);
});

test('presence: kept in the project folder, so co-authors on other accounts see each other', async () => {
  const root = fake.byName('SynTeX – paper')!;
  // Another account's records: written to the folder by its SynTeX. A record file it made
  // (older versions) is invisible here with drive.file access, so the folder is what counts.
  const [k2, v2] = sync.encodePresence('u2', 'Mehmet', 'main.tex', 3, Date.now());
  const [k3, v3] = sync.encodePresence('u3', 'Zeynep', 'refs.bib', 1, Date.now() - 5 * 60_000);
  const [k4, v4] = sync.encodePresence('u4', 'Eski', 'refs.bib', 1, Date.now() - 2 * 24 * 3600_000);
  root.properties = { ...root.properties, [k2]: v2, [k3]: v3, [k4]: v4 };
  engine(A).setPresence('main.tex', 7);
  await engine(A).flush();
  const st = engine(A).getStatus();
  assert.deepEqual(st.presence!.map((p) => [p.id, p.name, p.file, p.line]), [['u2', 'Mehmet', 'main.tex', 3]], 'stale records are hidden');
  const mine = sync.decodePresence(`${sync.PRESENCE_KEY}u1`, root.properties![`${sync.PRESENCE_KEY}u1`])!;
  assert.deepEqual([mine.name, mine.file, mine.line], ['Ayşe', 'main.tex', 7]);
  assert.ok(!Object.values(root.properties!).some((v) => v.includes('@')), 'no e-mail address in presence records');
  assert.ok(!(k4 in root.properties!), 'records older than a day are removed');
});

test('presence records fit Google\'s property size, and a path that doesn\'t is left out', () => {
  const sub = '114609026584511284361';
  const long = `${'çok-uzun-klasör/'.repeat(8)}main.tex`;
  const [k, v] = sync.encodePresence(sub, 'Ayşe Gül Yılmaz-Öztürk | Lab', long, 1234, Date.now());
  assert.ok(Buffer.byteLength(k + v) <= 124);
  const p = sync.decodePresence(k, v)!;
  assert.equal(p.file, null);
  assert.equal(p.line, 1234);
  assert.ok(!p.name.includes('|'));
  const [k2, v2] = sync.encodePresence(sub, 'Ayşe', 'sections/a|b.tex', null, Date.now());
  assert.deepEqual([sync.decodePresence(k2, v2)!.file, sync.decodePresence(k2, v2)!.line], ['sections/a|b.tex', null]);
});

test('a co-author who can\'t see the files is told where to choose them, and gets them once chosen', async () => {
  // drive.file: picking the folder gives access to the folder, not to what's inside it.
  const root = fake.byName('SynTeX – paper')!;
  const byPath = (name: string) => fake.byName(name)!.id;
  for (const f of fake.files.values()) if (f.id !== root.id) fake.hidden.add(f.id);
  try {
    const C = join(tmp, 'projects', await sync.joinProject(root.id));
    await engine(C).flush();
    let st = engine(C).getStatus();
    assert.equal(st.cantSeeFiles, true);
    assert.equal(st.needsAccessIn, root.id, 'choose in the project folder');
    assert.ok(!existsSync(join(C, 'main.tex')));

    // Everything in the project folder chosen, subfolders included (but not what's in them)
    for (const n of ['.syntex-project.json', 'main.tex', 'notes.txt', 'sections', 'figures']) fake.hidden.delete(byPath(n));
    await engine(C).flush();
    st = engine(C).getStatus();
    assert.equal(st.cantSeeFiles, false);
    assert.equal(get(C, 'main.tex'), get(A, 'main.tex'));
    assert.equal(JSON.parse(get(C, '.syntex/config.json')).main, 'main.tex', 'main file set once visible');
    assert.deepEqual(st.needsAccess, ['figures/fig.png', 'sections/introduction.tex', 'sections/method.tex']);
    assert.equal(st.needsAccessIn, byPath('figures'), 'then choose inside the first subfolder');

    fake.hidden.clear();
    await engine(C).flush();
    st = engine(C).getStatus();
    assert.deepEqual(st.needsAccess, []);
    assert.equal(st.needsAccessIn, null);
    assert.equal(get(C, 'sections/method.tex'), 'Yöntem.\n');
  } finally {
    fake.hidden.clear();
  }
});

test('unlinking stops syncing and keeps the files', async () => {
  await sync.unlinkDrive(B);
  assert.ok(!sync.isLinkedToDrive(B));
  assert.ok(existsSync(join(B, 'main.tex')));
  assert.deepEqual(sync.syncStatus(B), { linked: false });
});
