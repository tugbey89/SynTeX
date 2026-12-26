import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

const tmp = mkdtempSync(join(tmpdir(), 'syntex-paperpal-'));
const file = join(tmp, 'paperpal.json');
process.env.SYNTEX_PAPERPAL_FILE = file;

/** A stand-in for Paperpal's sign-in and its connector. */
const fake = {
  tokens: [] as Record<string, string>[],
  calls: [] as { name: string; args: Record<string, unknown> }[],
  valid: 'token-1',
  refreshFails: false,
  complete: false,
  toolError: '',
};
const body = async (req: IncomingMessage) => {
  const parts: Buffer[] = [];
  for await (const c of req) parts.push(c as Buffer);
  return Buffer.concat(parts).toString('utf8');
};
const check = (key: string, done: boolean, more = {}) => ({
  key,
  label: key,
  status: done ? 'complete' : 'running',
  summary: done ? `${key} result` : 'being analysed',
  findings: done ? [`${key} result`, 'Second finding'] : [],
  availability: '',
  details: { balance: { remaining: done ? 9000 : 10000, total: 10000, reload_date: '01-Jan-2099' }, ...more },
});
const runData = () => ({
  check_run_id: 'run-1',
  state: fake.complete ? 'complete' : 'running',
  checks: [
    check('plagiarism', fake.complete, { report_url: 'https://edit.paperpal.com/p/1' }),
    check('references', fake.complete, { report_url: 'https://paperpal.com.evil.example/x' }),
  ],
  blocked_checks: [{ key: 'journal', reason: 'Not on your plan' }],
  observation: { status: 'ok' },
});
const server = createServer(async (req, res) => {
  const text = await body(req);
  const send = (status: number, data: unknown, headers = {}) => res.writeHead(status, { 'Content-Type': 'application/json', ...headers }).end(JSON.stringify(data));
  if (req.url === '/auth/register') return send(201, { client_id: `client for ${JSON.parse(text).redirect_uris[0]}` });
  if (req.url === '/auth/token') {
    const q = Object.fromEntries(new URLSearchParams(text));
    fake.tokens.push(q);
    if (q.grant_type === 'refresh_token') {
      if (fake.refreshFails) return send(400, { error: 'invalid_grant' });
      fake.valid = 'token-2';
      return send(200, { access_token: 'token-2', expires_in: 3600 });
    }
    return q.code === 'good' ? send(200, { access_token: 'token-1', refresh_token: 'refresh-1', expires_in: 3600 }) : send(400, { error: 'invalid_grant', error_description: 'Bad code' });
  }
  if (req.headers.authorization !== `Bearer ${fake.valid}`) return send(401, {});
  const m = JSON.parse(text);
  if (m.method === 'initialize') return send(200, { jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2025-06-18' } }, { 'Mcp-Session-Id': 's1' });
  if (req.headers['mcp-session-id'] !== 's1') return send(400, {});
  if (m.id === undefined) return res.writeHead(202).end();
  const { name, arguments: args } = m.params;
  fake.calls.push({ name, args });
  const result = fake.toolError
    ? { isError: true, content: [{ type: 'text', text: fake.toolError }] }
    : { structuredContent: name === 'upload_document' ? { paperpal_file_id: 'f1', filename: args.filename, content_type: args.content_type, size_bytes: args.size_bytes } : runData() };
  // Answered as an event stream, with something else before the answer
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  res.end(`event: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress"}\n\nevent: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: m.id, result })}\n\n`);
});

const dir = join(tmp, 'project');
before(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  process.env.SYNTEX_PAPERPAL_TEST_BASE = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  mkdirSync(join(dir, '.syntex', 'build'), { recursive: true });
});
after(() => {
  server.close();
  server.closeAllConnections();
  rmSync(tmp, { recursive: true, force: true });
});

const signIn = async (code = 'good') => {
  const { startSignIn, finishSignIn } = await import('./paperpal.ts');
  const url = new URL(await startSignIn('http://127.0.0.1:41731'));
  await finishSignIn(code, url.searchParams.get('state')!);
  return url;
};

test('Paperpal sign-in: PKCE, a link works once, the token file is private', async () => {
  const { finishSignIn, startChecks } = await import('./paperpal.ts');
  await assert.rejects(startChecks(dir, 'main.tex', 'x.pdf', ['grammar']), /at least one check/);
  await assert.rejects(finishSignIn('good', 'forged'), /expired/);
  await assert.rejects(signIn('bad'), /Bad code/);
  assert.ok(!existsSync(file));
  const url = await signIn();
  assert.equal(url.searchParams.get('redirect_uri'), 'http://127.0.0.1:41731/api/paperpal/callback');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.ok((fake.tokens.at(-1)!.code_verifier ?? '').length >= 43);
  await assert.rejects(finishSignIn('good', url.searchParams.get('state')!), /already used/);
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
});

test('the PDF is sent once, its result is kept and followed', async () => {
  const { lastRun, startChecks } = await import('./paperpal.ts');
  const { buildOutput } = await import('./paths.ts');
  assert.equal(await lastRun(dir, 'main.tex'), null);
  await assert.rejects(startChecks(dir, 'main.tex', 'paper.pdf', ['plagiarism']), /compile first/);
  assert.equal(fake.calls.length, 0);

  const pdf = Buffer.from('%PDF-1.5 made-up \xff', 'latin1');
  writeFileSync(buildOutput(dir, 'main.tex', '.pdf'), pdf);
  const [run, second] = await Promise.allSettled([
    startChecks(dir, 'main.tex', 'paper.pdf', ['references', 'plagiarism', 'language']),
    startChecks(dir, 'main.tex', 'paper.pdf', ['plagiarism']),
  ]);
  assert.match(String((second as PromiseRejectedResult).reason), /already being sent/);
  assert.equal(run.status, 'fulfilled');
  assert.deepEqual(fake.calls.map((c) => c.name), ['upload_document', 'start_document_checks']);
  assert.deepEqual(Buffer.from(fake.calls[0].args.data_base64 as string, 'base64'), pdf);
  assert.equal(fake.calls[0].args.size_bytes, pdf.length);
  assert.deepEqual(fake.calls[1].args.checks, ['plagiarism', 'references']);

  assert.equal((await lastRun(dir, 'main.tex'))!.running, true);
  fake.complete = true;
  const done = (await lastRun(dir, 'main.tex'))!;
  assert.equal(done.running, false);
  assert.deepEqual(done.checks[0], { key: 'plagiarism', label: 'plagiarism', status: 'complete', summary: 'plagiarism result', findings: ['Second finding'], report: 'https://edit.paperpal.com/p/1' });
  assert.equal(done.checks[1].report, null, 'only links to Paperpal itself');
  assert.deepEqual(done.blocked, [{ key: 'journal', reason: 'Not on your plan' }]);
  // Finished: read from the project without asking Paperpal
  const asked = fake.calls.length;
  assert.deepEqual(await lastRun(dir, 'main.tex'), done);
  assert.equal(await lastRun(dir, 'other.tex'), null);
  assert.equal(fake.calls.length, asked);
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(saved.quota.plagiarism, { remaining: 9000, total: 10000, renewed: '01-Jan-2099' });
  assert.ok(!readFileSync(join(dir, '.syntex', 'paperpal.json'), 'utf8').includes('token'));
});

test('words left are forgotten once they are renewed', async () => {
  const { currentQuota } = await import('./paperpal.ts');
  const q = { remaining: 5, total: 10, renewed: '01-Jan-2027' };
  assert.deepEqual(currentQuota({ plagiarism: q }, Date.UTC(2026, 11, 26)), { plagiarism: q });
  assert.deepEqual(currentQuota({ plagiarism: q }, Date.UTC(2027, 0, 3)), {});
});

test('a refused token is renewed; an ended sign-in asks to connect again', async () => {
  const { disconnect, startChecks } = await import('./paperpal.ts');
  fake.valid = 'none yet';
  await startChecks(dir, 'main.tex', 'paper.pdf', ['plagiarism']);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).refreshToken, 'refresh-1', 'kept when no new one is given');

  fake.toolError = 'Word limit reached';
  await assert.rejects(startChecks(dir, 'main.tex', 'paper.pdf', ['plagiarism']), /Word limit reached/);
  fake.toolError = '';

  fake.valid = 'none';
  fake.refreshFails = true;
  await assert.rejects(startChecks(dir, 'main.tex', 'paper.pdf', ['plagiarism']), /connect again/);
  assert.ok(!existsSync(file));
  fake.refreshFails = false;
  fake.valid = 'token-1';
  await signIn();
  assert.ok(existsSync(file));
  await disconnect();
  assert.ok(!existsSync(file));
});
