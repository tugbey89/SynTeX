import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

// The whole server on temporary projects and settings. The environment comes before the import.
const tmp = mkdtempSync(join(tmpdir(), 'syntex-server-'));
const projects = join(tmp, 'projects');
process.env.SYNTEX_PROJECTS = projects;
process.env.SYNTEX_LINKS = join(tmp, 'links.json');
process.env.SYNTEX_SETTINGS = join(tmp, 'settings.json');
process.env.SYNTEX_RECENT = join(tmp, 'recent.json');
process.env.SYNTEX_PROJECT_MENU = join(tmp, 'menu.json');
process.env.SYNTEX_GOOGLE_TOKEN_FILE = join(tmp, 'google.json');
process.env.SYNTEX_GOOGLE_CLIENT_FILE = join(tmp, 'client.json');
process.env.SYNTEX_GDRIVE_BACKUP_FILE = join(tmp, 'backup.json');

let url = '';
let stop: () => Promise<void>;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const file = (rel: string) => `${url}/api/projects/paper/file?path=${encodeURIComponent(rel)}`;
const content = async (rel: string) => ((await (await fetch(file(rel))).json()) as { content: string }).content;
const save = (rel: string, text: string, ifMatch: string) =>
  fetch(file(rel), {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ content: text, ifMatch: createHash('sha1').update(ifMatch).digest('hex') }),
  });

before(async () => {
  mkdirSync(join(projects, 'paper'), { recursive: true });
  writeFileSync(join(projects, 'paper', 'main.tex'), 'one\r\ntwo\r\n');
  // A stand-in "claude" that says nothing and doesn't end by itself for a while
  const bin = join(tmp, 'bin');
  mkdirSync(bin);
  if (process.platform === 'win32') {
    writeFileSync(join(bin, 'claude.cmd'), '@echo off\r\nping -n 20 127.0.0.1 >nul\r\n');
    process.env.PATH = `${bin};${process.env.PATH}`;
  } else {
    writeFileSync(join(bin, 'claude'), '#!/bin/sh\nexec sleep 20\n');
    const shell = join(bin, 'fake-shell');
    writeFileSync(shell, `#!/bin/sh\nshift; shift\nPATH='${bin}:/usr/bin:/bin' exec /bin/sh -c "$1"\n`);
    for (const f of [join(bin, 'claude'), shell]) chmodSync(f, 0o755);
    process.env.SYNTEX_SHELL = shell;
  }
  const server = await import('./index.ts');
  assert.equal(server.PROJECTS_DIR, projects, 'tests must not touch the real projects folder');
  url = await server.startServer({ port: 0 });
  stop = server.stopServer;
});

after(async () => {
  await stop();
  // Without blocking: the stand-in agent, which has the project folder open, is being ended meanwhile
  await rm(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

test('a file with \\r\\n line ends is edited as \\n text, saved without a conflict, and keeps its line ends', async () => {
  const text = await content('main.tex');
  assert.equal(text, 'one\ntwo\n');
  assert.equal((await save('main.tex', 'one\ntwo\nthree\n', text)).status, 200);
  assert.equal(readFileSync(join(projects, 'paper', 'main.tex'), 'utf8'), 'one\r\ntwo\r\nthree\r\n');
  assert.equal((await save('main.tex', 'x', text)).status, 409, 'changed since that text was read');
});

test('a Windows-1254 file opens with its letters, and is saved as UTF-8', async () => {
  writeFileSync(join(projects, 'paper', 'tr.tex'), Buffer.from([0xfe, 0x65, 0x6b, 0x65, 0x72])); // şeker
  assert.equal(await content('tr.tex'), 'şeker');
  assert.equal((await save('tr.tex', 'şekerli', 'şeker')).status, 200);
  assert.equal(readFileSync(join(projects, 'paper', 'tr.tex'), 'utf8'), 'şekerli');
});

test('an agent whose page closed while it was starting doesn\'t block the project', async () => {
  const start = () => {
    const r = request(`${url}/api/projects/paper/ai/agent`, { method: 'POST', headers: { 'content-type': 'application/json', origin: url } });
    r.on('error', () => {});
    r.end(JSON.stringify({ agent: 'claude', message: 'hello' }));
    return r;
  };
  const first = start();
  await sleep(20); // still looking for the installed agents and reading the project's files
  first.destroy();
  for (let i = 0; ; i++) {
    const r = start();
    const status = await new Promise<number>((resolve) => r.on('response', (res) => (res.resume(), resolve(res.statusCode!))));
    r.destroy();
    if (status === 200) break;
    assert.equal(status, 409);
    assert.ok(i < 40, 'still "already working on this project"');
    await sleep(200);
  }
});

test('security: blocks cross-origin CSRF, hidden .syntex access, EISDIR, and sandboxes raw SVG', async () => {
  // Cross-origin state-changing request must be rejected with 403
  const csrf = await fetch(file('main.tex'), {
    method: 'PUT',
    headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
    body: JSON.stringify({ content: 'pwned' }),
  });
  assert.equal(csrf.status, 403);

  // Hidden .syntex paths must not be readable or writable via /file endpoint
  mkdirSync(join(projects, 'paper', '.syntex'), { recursive: true });
  writeFileSync(join(projects, 'paper', '.syntex', 'secret.json'), '{"token":"x"}');
  assert.equal((await fetch(file('.syntex/secret.json'))).status, 400);
  assert.equal(
    (await fetch(file('.syntex/secret.json'), { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: 'x' }) })).status,
    400,
  );

  // Raw SVG served via /file must carry sandbox CSP and nosniff headers
  writeFileSync(join(projects, 'paper', 'fig.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  const svgRes = await fetch(file('fig.svg'));
  assert.equal(svgRes.status, 200);
  assert.match(svgRes.headers.get('content-security-policy') ?? '', /sandbox/);
  assert.equal(svgRes.headers.get('x-content-type-options'), 'nosniff');

  // Reading a directory via /file must not crash with 500 EISDIR
  mkdirSync(join(projects, 'paper', 'subdir'), { recursive: true });
  const dirRes = await fetch(file('subdir'));
  assert.notEqual(dirRes.status, 500);
  assert.ok(dirRes.status === 400 || dirRes.status === 404);
});
