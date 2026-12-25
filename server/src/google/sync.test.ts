import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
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
const onDrive = (name: string) => fake.text(name);
const md5 = (s: string) => createHash('md5').update(s).digest('hex');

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

test('sharing uploads every file as a plain file, folders as folders', async () => {
  const r = await sync.shareProject('paper', A, 'main.tex');
  assert.match(r.folderUrl, /^https:\/\/drive\.google\.com\/drive\/folders\//);
  const root = fake.byName('SynTeX – paper')!;
  assert.equal(root.mimeType, 'application/vnd.google-apps.folder');
  assert.equal(onDrive('main.tex'), get(A, 'main.tex'));
  assert.equal(fake.byName('main.tex')!.mimeType, 'text/plain');
  assert.equal(onDrive('intro.tex'), 'Birinci satır.\nİkinci satır.\nÜçüncü satır.\n');
  assert.equal(onDrive('notes.txt'), 'windows\nline ends\n');
  assert.equal(fake.byName('intro.tex')!.parents[0], fake.byName('sections')!.id);
  assert.deepEqual([...fake.byName('fig.png')!.data!], [0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  assert.ok(![...fake.files.values()].some((f) => f.mimeType === 'application/vnd.google-apps.document'), 'no Google Docs');
  const manifest = JSON.parse(fake.text('.syntex-project.json')!);
  assert.equal(manifest.main, 'main.tex');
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

test('a local edit reaches Drive, then the other copy', async () => {
  put(A, 'sections/intro.tex', 'Birinci satır.\nİkinci satır, değişti.\nÜçüncü satır.\n');
  await engine(A).flush();
  assert.equal(onDrive('intro.tex'), 'Birinci satır.\nİkinci satır, değişti.\nÜçüncü satır.\n');
  await engine(B).flush();
  assert.equal(get(B, 'sections/intro.tex'), 'Birinci satır.\nİkinci satır, değişti.\nÜçüncü satır.\n');
  // CRLF line ends stay as they were in A's copy
  fake.upload(fake.byName('notes.txt')!.id, 'windows\nline ends\nadded on Drive\n');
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
  assert.equal(onDrive('intro.tex'), both);
  assert.equal(get(A, 'sections/intro.tex'), both);
  assert.equal(get(B, 'sections/intro.tex'), both);
});

test('where both changed the same words, the local text is kept and the other saved in History', async () => {
  const id = fake.byName('refs.bib')!.id;
  put(A, 'refs.bib', '@article{a, title={Local title}}\n');
  fake.upload(id, '@article{a, title={Remote title}}\n@book{b}\n');
  await engine(A).flush();
  // Local text kept where both changed; the other side's addition merged in
  assert.equal(get(A, 'refs.bib'), '@article{a, title={Local title}}\n@book{b}\n');
  assert.equal(onDrive('refs.bib'), get(A, 'refs.bib'));
  const versions = readdirSync(join(A, '.syntex', 'history', 'refs.bib'));
  const conflict = versions.find((v) => v.endsWith('-conflict'))!;
  assert.match(readFileSync(join(A, '.syntex', 'history', 'refs.bib', conflict), 'utf8'), /Remote title/);
  assert.ok(engine(A).getStatus().notices!.some((n) => /sync conflict/.test(n.text)));
  await engine(B).flush();
});

test('an upload replaced a moment later by one that didn\'t see it is merged back in', async () => {
  const id = fake.byName('main.tex')!.id;
  const before = get(A, 'main.tex');
  put(A, 'main.tex', before.replace('Giriş metni.', 'Giriş metni, A.'));
  await engine(A).flush();
  // A co-author's SynTeX had the text from before A's upload, and uploads over it.
  const theirs = before.replace('\\end{document}', '% B\n\\end{document}');
  // (SynTeX 0.4.2 and earlier say so in a property only the same Google client sees.)
  fake.upload(id, theirs, { appProperties: { [sync.OLD_BASE_PROP]: md5(before) } });
  await engine(A).flush();
  const both = before.replace('Giriş metni.', 'Giriş metni, A.').replace('\\end{document}', '% B\n\\end{document}');
  assert.equal(get(A, 'main.tex'), both);
  assert.equal(onDrive('main.tex'), both);
  await engine(B).flush();
  assert.equal(get(B, 'main.tex'), both);
});

/** Syncs one copy with its own Google client, as co-authors may each have theirs. */
const syncAs = async (client: string, dir: string) => {
  fake.client = client;
  try {
    await engine(dir).flush();
  } finally {
    fake.client = 'syntex';
  }
};
/** Puts a text in both copies and on Drive, then has A change its first line. */
const startFrom = async (first: string, then: string) => {
  const text = (line: string, last = 'Last line.') => `${line}\nIn between.\n${last}\n`;
  put(A, 'main.tex', text(first));
  await syncAs('client-a', A);
  await syncAs('client-b', B);
  assert.equal(get(B, 'main.tex'), text(first));
  put(A, 'main.tex', text(then));
  return text;
};

test('co-authors with their own Google clients uploading at the same moment both keep their text', async () => {
  const text = await startFrom('Race.', 'Race, changed by A.');
  put(B, 'main.tex', text('Race.', 'Last line, changed by B.'));
  // A's upload lands while B's, which hasn't seen it, is under way.
  fake.beforeUpdate = async () => {
    await syncAs('client-a', A);
    assert.equal(onDrive('main.tex'), text('Race, changed by A.'));
    fake.client = 'client-b';
  };
  await syncAs('client-b', B);
  assert.equal(onDrive('main.tex'), text('Race.', 'Last line, changed by B.'), 'B replaced A\'s upload');
  await syncAs('client-a', A);
  await syncAs('client-b', B);
  const both = text('Race, changed by A.', 'Last line, changed by B.');
  assert.equal(get(A, 'main.tex'), both);
  assert.equal(get(B, 'main.tex'), both);
  assert.equal(onDrive('main.tex'), both);
});

test('a co-author with another Google client can change words just written here', async () => {
  const text = await startFrom('Words.', 'Words, first version.');
  await syncAs('client-a', A);
  await syncAs('client-b', B);
  // B has seen A's sentence, and corrects it.
  put(B, 'main.tex', text('Words, corrected.'));
  await syncAs('client-b', B);
  await syncAs('client-a', A);
  await syncAs('client-b', B);
  assert.equal(get(A, 'main.tex'), text('Words, corrected.'));
  assert.equal(get(B, 'main.tex'), text('Words, corrected.'));
});

test('words just written here and then changed in Drive by another program stay changed', async () => {
  const text = await startFrom('Other.', 'Other, from SynTeX.');
  await syncAs('client-a', A);
  fake.upload(fake.byName('main.tex')!.id, text('Other, from elsewhere.'));
  await syncAs('client-a', A);
  await syncAs('client-b', B);
  assert.equal(get(A, 'main.tex'), text('Other, from elsewhere.'));
  assert.equal(get(B, 'main.tex'), text('Other, from elsewhere.'));
});

test('renames, new files, deletions and figures travel both ways', async () => {
  const docId = fake.byName('intro.tex')!.id;
  renameSync(join(A, 'sections/intro.tex'), join(A, 'sections/introduction.tex'));
  put(B, 'sections/method.tex', 'Yöntem.\n');
  put(A, 'figures/fig.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 9, 9]));
  await engine(A).flush();
  await engine(B).flush();
  await engine(A).flush();
  // Rename kept the same Drive file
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
});

test('notes on the text reach the other copy, one file per note', async () => {
  const { addNote, readNotes } = await import('../notes.ts');
  const anchor = { quote: 'satır', before: 'Birinci ', after: '.', line: 1 };
  const note = await addNote(A, { type: 'note', thread: '', by: 'Ayşe', file: 'sections/intro.tex', anchor, text: 'Kaynak?' });
  await engine(A).flush();
  await engine(B).flush();
  // Answered in one copy while the other adds a note: both arrive, nothing to merge
  await addNote(B, { type: 'reply', thread: note.id, by: 'Can', text: 'Ekledim.' });
  await addNote(A, { type: 'note', thread: '', by: 'Ayşe', file: 'main.tex', anchor, text: 'Başlık' });
  for (const dir of [B, A, B]) await engine(dir).flush();
  const texts = async (dir: string) => (await readNotes(dir)).map((e) => ('text' in e ? e.text : e.type)).sort();
  assert.deepEqual(await texts(A), ['Başlık', 'Ekledim.', 'Kaynak?']);
  assert.deepEqual(await texts(B), await texts(A));
});

test('presence: kept in the project folder, so co-authors on other accounts see each other', async () => {
  const root = fake.byName('SynTeX – paper')!;
  // Another account's records: written to the folder by its SynTeX.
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

test('a project shared by an earlier SynTeX, with Google Docs, is converted to plain files once', async () => {
  // As earlier versions left it: text files as Docs, a manifest with a file list.
  const old = (await import('./drive.ts')).createFolder;
  const folder = await old('SynTeX – old paper');
  const sec = await old('sections', folder.id);
  const main = fake.addDoc('main.tex', folder.id, '\\documentclass{article}\nEski metin.\n');
  const intro = fake.addDoc('intro.tex', sec.id, 'Giriş.\n');
  fake.addDoc('Meeting notes', folder.id, 'not a project file');
  await (await import('./drive.ts')).uploadFile('.syntex-project.json', folder.id, Buffer.from(JSON.stringify({ format: 1, main: 'main.tex', files: {} })));

  // One co-author has it from before, with a change not sent yet.
  const C = join(tmp, 'projects', 'old-c');
  put(C, 'main.tex', '\\documentclass{article}\nEski metin, C.\n');
  put(C, 'sections/intro.tex', 'Giriş.\n');
  put(C, '.syntex/gdrive.json', JSON.stringify({
    format: 1,
    folderId: folder.id,
    folders: { '': folder.id, sections: sec.id },
    files: {
      'main.tex': { id: main.id, kind: 'doc', parent: folder.id, base: '\\documentclass{article}\nEski metin.\n', rev: 'r1' },
      'sections/intro.tex': { id: intro.id, kind: 'doc', parent: sec.id, base: 'Giriş.\n', rev: 'r1' },
    },
  }));
  // Another has it too, also with a change of their own.
  const D = join(tmp, 'projects', 'old-d');
  put(D, 'main.tex', '\\documentclass{article}\nEski metin.\n');
  put(D, 'sections/intro.tex', 'Giriş, D.\n');
  put(D, '.syntex/gdrive.json', get(C, '.syntex/gdrive.json'));

  await engine(C).flush();
  const plain = [...fake.files.values()].find((f) => f.name === 'main.tex' && f.parents[0] === folder.id && !f.trashed)!;
  assert.ok(main.trashed && intro.trashed, 'the Docs went to the trash');
  assert.ok(!fake.byName('Meeting notes')!.trashed, 'other Docs are left alone');
  assert.equal(plain.mimeType, 'text/plain');
  assert.equal(get(C, 'main.tex'), '\\documentclass{article}\nEski metin, C.\n', 'no byte order mark, no CR, local change kept');
  assert.equal(plain.data!.toString(), get(C, 'main.tex'));
  assert.ok(engine(C).getStatus().notices!.some((n) => /2 Google Docs/.test(n.text)));

  // D's SynTeX follows the plain files and sends its own change.
  await engine(D).flush();
  await engine(C).flush();
  assert.equal(get(D, 'main.tex'), '\\documentclass{article}\nEski metin, C.\n');
  assert.equal(get(C, 'sections/intro.tex'), 'Giriş, D.\n');
  assert.equal(sync.readState(D)!.files['main.tex'].kind, 'text');

  // Joining it now gets plain files and the main file.
  const E = join(tmp, 'projects', await sync.joinProject(folder.id));
  assert.equal(get(E, 'sections/intro.tex'), 'Giriş, D.\n');
  assert.equal(JSON.parse(get(E, '.syntex/config.json')).main, 'main.tex');
});

test('an account connected for its own files only is asked to connect again', async () => {
  const file = process.env.SYNTEX_GOOGLE_TOKEN_FILE!;
  const saved = readFileSync(file, 'utf8');
  const { resetAuthCache } = await import('./auth.ts');
  writeFileSync(file, JSON.stringify({ ...JSON.parse(saved), scope: 'openid https://www.googleapis.com/auth/drive.file' }));
  resetAuthCache();
  try {
    await assert.rejects(engine(A).flush(), /whole Google Drive/);
    assert.equal(engine(A).getStatus().state, 'disconnected');
  } finally {
    writeFileSync(file, saved);
    resetAuthCache();
  }
});

test('a Drive folder too large to sync isn\'t downloaded, and leaves nothing behind', async () => {
  const drive = await import('./drive.ts');
  const big = await drive.createFolder('Arşiv');
  for (let i = 0; i <= 2000; i++) fake.files.set(`big${i}`, { id: `big${i}`, name: `f${i}.png`, mimeType: 'image/png', parents: [big.id], trashed: false, version: 1, data: Buffer.from('x') });
  try {
    await assert.rejects(sync.joinProject(big.id), /too large/);
    assert.ok(!existsSync(join(tmp, 'projects', 'Arşiv')));
  } finally {
    for (let i = 0; i <= 2000; i++) fake.files.delete(`big${i}`);
  }
});

test('a figure changed on both sides: Drive\'s is kept, the local one goes to .syntex/trash', async () => {
  await engine(A).flush();
  const mine = Buffer.from([0x89, 0x50, 0x4e, 0x47, 7, 7, 7]);
  put(A, 'figures/fig.png', mine);
  fake.upload(fake.byName('fig.png')!.id, 'co-author\'s figure');
  await engine(A).flush();
  assert.equal(onDrive('fig.png'), 'co-author\'s figure', 'not replaced unseen');
  assert.equal(get(A, 'figures/fig.png'), 'co-author\'s figure');
  const kept = readdirSync(join(A, '.syntex', 'trash')).filter((n) => n.endsWith('fig.png'));
  assert.ok(kept.some((n) => readFileSync(join(A, '.syntex', 'trash', n)).equals(mine)));
  assert.ok(engine(A).getStatus().notices!.some((n) => n.path === 'figures/fig.png'));
  // Changed here only: sent as before
  put(A, 'figures/fig.png', mine);
  await engine(A).flush();
  assert.deepEqual(fake.byName('fig.png')!.data, mine);
});

test('a file that isn\'t UTF-8 reaches Drive with its letters, and its original is kept', async () => {
  const old = Buffer.from([0xfe, 0x65, 0x6b, 0x65, 0x72, 0x0a]); // "şeker" in Windows-1254
  put(A, 'eski.tex', old);
  await engine(A).flush();
  assert.equal(onDrive('eski.tex'), 'şeker\n');
  assert.deepEqual(readFileSync(join(A, 'eski.tex')), old, 'the local file is left as it is');
  fake.upload(fake.byName('eski.tex')!.id, 'şeker, çay\n');
  await engine(A).flush();
  assert.equal(get(A, 'eski.tex'), 'şeker, çay\n');
  const kept = readdirSync(join(A, '.syntex', 'trash')).filter((n) => n.endsWith('eski.tex'));
  assert.ok(kept.some((n) => readFileSync(join(A, '.syntex', 'trash', n)).equals(old)));
});

test('no connection: the sync says offline and goes on later', async () => {
  const text = get(A, 'eski.tex');
  put(A, 'eski.tex', `${text}offline\n`);
  process.env.SYNTEX_GOOGLE_TEST_BASE = 'http://127.0.0.1:1';
  try {
    await assert.rejects(engine(A).flush(), /Can't reach Google/);
    assert.equal(engine(A).getStatus().state, 'offline');
  } finally {
    process.env.SYNTEX_GOOGLE_TEST_BASE = fake.url;
  }
  await engine(A).flush();
  assert.equal(onDrive('eski.tex'), `${text}offline\n`);
});

test('a folder being moved isn\'t synced, and its engine writes nothing after it closed', async () => {
  const e = sync.engineFor(A)!;
  await sync.withoutEngine(A, async () => {
    assert.equal(sync.engineFor(A), null);
    rmSync(join(A, '.syntex', 'gdrive.json'));
    await e.flush();
    assert.ok(!sync.isLinkedToDrive(A), 'the link isn\'t written back');
  });
});

test('unlinking stops syncing and keeps the files', async () => {
  await sync.unlinkDrive(B);
  assert.ok(!sync.isLinkedToDrive(B));
  assert.ok(existsSync(join(B, 'main.tex')));
  assert.deepEqual(sync.syncStatus(B), { linked: false });
});

test('remote rename collision skip does not duplicate Drive IDs or trash remote files', async () => {
  const dir = join(tmp, 'projects', 'rename-collision');
  put(dir, 'a.tex', 'File A\n');
  put(dir, 'b.tex', 'File B\n');
  await sync.shareProject('rename-collision', dir, 'a.tex');
  const root = fake.byName('SynTeX – rename-collision')!;
  const eng = engine(dir);
  await eng.flush();

  // Remote renames a.tex -> b.tex while local also has a separate b.tex (not yet synced or diverged)
  const fileA = [...fake.files.values()].find((f) => f.parents[0] === root.id && f.name === 'a.tex' && !f.trashed)!;
  fileA.name = 'b.tex';
  fileA.version++;
  // Put a fresh unsynced file at b.tex locally by removing its tracked state? Even simpler:
  // Remote renames a.tex -> c.tex while local independently created c.tex
  fileA.name = 'c.tex';
  put(dir, 'c.tex', 'Local C\n');
  await eng.flush();

  // Neither the remote fileA nor local c.tex should be trashed, and state must not have duplicate IDs.
  assert.ok(!fileA.trashed, 'remote file must not be trashed on rename collision');
  const state = sync.readState(dir)!;
  const ids = Object.values(state.files).map((f) => f.id);
  assert.equal(new Set(ids).size, ids.length, 'no duplicate Drive IDs in sync state');
});

test('vanished newSince file does not wedge localPass', async () => {
  const dir = join(tmp, 'projects', 'vanished-new');
  put(dir, 'main.tex', 'Main\n');
  await sync.shareProject('vanished-new', dir, 'main.tex');
  const eng = engine(dir);
  await eng.flush();

  // Create a brand new local file, flush half-way (simulate an interrupted rename/vanish)
  const statePath = join(dir, '.syntex', 'gdrive.json');
  const st = JSON.parse(readFileSync(statePath, 'utf8'));
  // Seed a stale tracked entry that was removed locally while another brand-new file vanished mid-pass
  put(dir, 'temp.tex', 'temporary\n');
  rmSync(join(dir, 'temp.tex'));
  writeFileSync(statePath, JSON.stringify(st));
  await eng.flush();
  assert.equal(eng.getStatus().state, 'synced');
});
