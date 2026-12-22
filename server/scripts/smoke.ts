// End-to-end check of the server on the current platform (used by CI on Linux, Windows and macOS):
// creates a project with a subfolder, runs a command in the built-in terminal, compiles it with
// Tectonic, and checks paths, SyncTeX, renaming, linked folders and journal conversion. Needs
// Tectonic (TECTONIC, bin/ or PATH).
//
//   npx tsx scripts/smoke.ts
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = mkdtempSync(join(tmpdir(), 'syntex-smoke-'));
process.env.SYNTEX_PROJECTS = join(root, 'projects');
process.env.SYNTEX_LINKS = join(root, 'config', 'links.json');
process.env.SYNTEX_SETTINGS = join(root, 'config', 'settings.json');

const { startServer, stopServer } = await import('../src/index.ts');
const base = await startServer({ port: 0 });
const step = (s: string) => console.log(`• ${s}`);

async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(base + path, {
    method,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status}: ${text}`);
  return (text ? JSON.parse(text) : null) as T;
}
const P = '/api/projects/smoke';

try {
  const status = await api<{ tectonic: string | null }>('GET', '/api/status');
  step(`status: ${JSON.stringify(status)}`);

  await api('POST', '/api/projects', { name: 'smoke' });
  await api('PUT', `${P}/file?path=${encodeURIComponent('sections/intro.tex')}`, {
    content: 'Smoke test paragraph from a section file.\r\n',
    create: true,
  });
  const { content } = await api<{ content: string }>('GET', `${P}/file?path=main.tex`);
  const main = content.replace(/\\begin\{abstract\}/, '\\input{sections/intro}\n\n\\begin{abstract}');
  assert.notEqual(main, content, 'template has an abstract to anchor the \\input');
  await api('PUT', `${P}/file?path=main.tex`, { content: main });

  const { files } = await api<{ files: { path: string }[] }>('GET', `${P}/files`);
  step(`files: ${files.map((f) => f.path).join(', ')}`);
  assert.ok(files.some((f) => f.path === 'sections/intro.tex'), 'file paths use "/" on every platform');

  // The built-in terminal: a real shell in a pseudo-terminal (node-pty), started in the project's folder
  const { default: WebSocket } = await import('ws');
  const termUrl = `${base.replace(/^http/, 'ws')}${P}/terminal`;
  const refused = await new Promise<number>((resolve) => {
    const ws = new WebSocket(termUrl, { origin: 'https://example.com' });
    ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
    ws.on('open', () => (ws.close(), resolve(101)));
    ws.on('error', () => resolve(-1));
  });
  assert.equal(refused, 403, "another website can't open the terminal");
  const win = process.platform === 'win32';
  const termOut = await new Promise<string>((resolve, reject) => {
    const ws = new WebSocket(termUrl, { origin: base });
    let text = '';
    let sent = false;
    const timer = setTimeout(() => (ws.terminate(), reject(new Error(`terminal: no answer within 60 s. Output:\n${text}`))), 60_000);
    ws.on('open', () => ws.send(JSON.stringify({ type: 'start', cols: 250, rows: 30 })));
    ws.on('message', (d) => {
      text += String(d);
      // The shell is up once it prints something (its prompt); the answer is computed, so the
      // echoed command line can't be mistaken for it
      if (!sent) {
        sent = true;
        const cmd = win ? 'echo "term-$(40+2) [$((Get-Location).Path)]"; exit' : 'echo "term-$((40+2)) [$PWD]"; exit';
        setTimeout(() => ws.send(JSON.stringify({ type: 'input', data: `${cmd}\r` })), 500);
      }
    });
    ws.on('close', () => (clearTimeout(timer), resolve(text)));
    ws.on('error', (e) => (clearTimeout(timer), reject(e)));
  });
  const plain = termOut.replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(\x07|\x1b\\)|\x1b[=>]|[\r\n]/g, '');
  const answer = /term-42 \[([^\]]+)\]/.exec(plain);
  step(`terminal: ${answer ? answer[0] : JSON.stringify(plain.slice(-300))}`);
  assert.ok(answer, 'the shell runs commands');
  assert.match(answer[1], /[/\\]smoke$/, "in the project's folder");

  const compiled = await api<{ ok: boolean; pdf: boolean; durationMs: number; diagnostics: unknown[]; output: string }>(
    'POST',
    `${P}/compile`,
    { main: 'main.tex' },
  );
  step(`compile: ok=${compiled.ok} pdf=${compiled.pdf} ${compiled.durationMs} ms`);
  if (!compiled.ok) console.log(compiled.output);
  assert.ok(compiled.ok && compiled.pdf, 'compiles to a PDF');
  assert.equal((await fetch(`${base}${P}/pdf?main=main.tex&v=1`)).status, 200);

  const fwd = await api<{ boxes: { page: number; x: number; y: number; w: number; h: number }[] }>(
    'GET',
    `${P}/synctex/forward?main=main.tex&file=${encodeURIComponent('sections/intro.tex')}&line=1`,
  );
  step(`synctex forward: ${JSON.stringify(fwd.boxes[0])}`);
  assert.ok(fwd.boxes.length > 0, 'SyncTeX finds the section file by its project-relative path');
  const b = fwd.boxes[0];
  const inv = await api<{ result: { file: string; line: number } | null }>(
    'GET',
    `${P}/synctex/inverse?main=main.tex&page=${b.page}&x=${b.x + 5}&y=${b.y + b.h / 2}`,
  );
  step(`synctex inverse: ${JSON.stringify(inv.result)}`);
  assert.equal(inv.result?.file, 'sections/intro.tex');

  // Renaming that only changes case must work on case-insensitive file systems too.
  await api('PUT', `${P}/file?path=Notes.tex`, { content: '% notes\n', create: true });
  await api('POST', `${P}/rename`, { from: 'Notes.tex', to: 'notes.tex' });
  const after = await api<{ files: { path: string }[] }>('GET', `${P}/files`);
  assert.ok(after.files.some((f) => f.path === 'notes.tex'), 'case-only rename');
  step('case-only rename: ok');

  await assert.rejects(api('PUT', `${P}/file?path=${encodeURIComponent('bad:name.tex')}`, { content: '', create: true }), /400/);
  step('invalid file name rejected: ok');

  const outside = join(root, 'Outside Paper');
  mkdirSync(join(outside, 'figures'), { recursive: true });
  writeFileSync(join(outside, 'main.tex'), '\\documentclass{article}\\begin{document}Hi\\end{document}\n');
  writeFileSync(join(outside, 'figures', 'a.txt'), 'x');
  const { name } = await api<{ name: string }>('POST', '/api/projects/link', { path: outside });
  const linkedFiles = await api<{ files: { path: string }[] }>('GET', `/api/projects/${encodeURIComponent(name)}/files`);
  step(`linked folder "${name}": ${linkedFiles.files.map((f) => f.path).join(', ')}`);
  assert.ok(linkedFiles.files.some((f) => f.path === 'figures/a.txt'));
  if (process.platform === 'win32') {
    // Same folder typed with different case: Windows paths are case-insensitive.
    const again = await api<{ name: string }>('POST', '/api/projects/link', { path: outside.toLowerCase() });
    assert.equal(again.name, name);
  }

  const conv = await api<{ project: string }>('POST', `${P}/convert`, { journal: 'prb', main: 'main.tex', overwrite: true });
  step(`converted: ${JSON.stringify(conv)}`);

  // For submitting: the .zip has to compile without the project, and changes are marked in a PDF of their own
  const pack = await api<{ path: string; test: { ok: boolean }; files: unknown[] }>('POST', `${P}/submission`, {
    main: 'main.tex',
    options: { oneFile: true, stripComments: true, inlineBib: false, withPdf: true },
  });
  step(`submission package: ${JSON.stringify(pack).slice(0, 300)}`);
  assert.ok(pack.test.ok, 'the package compiles on its own');
  await api('PUT', `${P}/file?path=old.tex`, { content: main.replace('\\input{sections/intro}', 'An earlier paragraph with other words.'), create: true });
  const marked = await api<{ path: string; level: string; added: number; deleted: number }>('POST', `${P}/changes`, { main: 'main.tex', file: 'old.tex' });
  step(`marked changes: ${JSON.stringify(marked)}`);
  assert.ok(marked.added > 0 && marked.deleted > 0);
  const made = (await api<{ files: { path: string }[] }>('GET', `${P}/files`)).files.map((f) => f.path);
  assert.ok(made.includes(pack.path) && made.includes(marked.path), 'both are in the project');

  await api('DELETE', `${P}/file?path=${encodeURIComponent('sections/intro.tex')}`);
  step('delete to trash: ok');
  console.log('\nSmoke test passed.');
} finally {
  await stopServer();
}
