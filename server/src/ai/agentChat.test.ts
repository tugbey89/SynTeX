import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { agentChatArgs, agentChoice, commandPrompt, promptFits } from '../agents.ts';
import { listVersions } from '../history.ts';
import { agentChat, chatMessage, ChatParser, compareSnapshots, noteSave, stopChat, undoChat, type ChatEvent, type Snapshot } from './agentChat.ts';

const feed = (agent: string, lines: unknown[]) => {
  const p = new ChatParser(agent);
  const text = lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n');
  // In uneven pieces, as a pipe gives them; the last line has no line end
  const out = [];
  for (let i = 0; i < text.length; i += 37) out.push(...p.feed(text.slice(i, i + 37)));
  return { events: [...out, ...p.end()], result: p.result };
};

// Lines as Claude Code and Antigravity write them
const CLAUDE = [
  'login shell greeting',
  { type: 'system', subtype: 'init', session_id: 's-1' },
  { type: 'stream_event', event: { type: 'message_start' } },
  { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Bakı' } } },
  { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'yorum.' } } },
  { type: 'assistant', message: { content: [{ type: 'text', text: 'Bakıyorum.' }, { type: 'tool_use', id: 't', name: 'Edit', input: { file_path: '/p/main.tex' } }] } },
  { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't' }] } },
  { type: 'assistant', parent_tool_use_id: 'x', message: { content: [{ type: 'text', text: 'subagent' }] } },
  { type: 'stream_event', event: { type: 'message_start' } },
  { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Bitti.' } } },
  { type: 'result', subtype: 'success', is_error: false, result: 'Bitti.', session_id: 's-1' },
];
const AGY = [
  { event: 'init', conversation_id: 'c-1' },
  { event: 'step_update', step_update: { step_type: 'tool', state: 'ACTIVE', tool_name: 'edit_file', tool_info: { parameters: { Path: '/p/main.tex' } } } },
  { event: 'step_update', step_update: { step_type: 'tool', state: 'DONE', tool_name: 'edit_file', tool_info: { parameters: { Path: '/p/main.tex' } } } },
  { event: 'step_update', step_update: { step_type: 'agent_response', state: 'ACTIVE', text_delta: 'Tamam' } },
  { event: 'step_update', step_update: { step_type: 'agent_response', state: 'DONE', text_delta: '.' } },
  { event: 'result', result: { status: 'SUCCESS', response: 'Tamam.' } },
];

test('agent output: conversation, text and tools of Claude Code and Antigravity', () => {
  const c = feed('claude', CLAUDE);
  assert.deepEqual(c.events, [
    { t: 'session', id: 's-1' },
    { t: 'delta', text: 'Bakı' },
    { t: 'delta', text: 'yorum.' },
    { t: 'tool', name: 'Edit', file: '/p/main.tex' },
    { t: 'delta', text: '\n\nBitti.' },
  ]);
  assert.deepEqual(c.result, { ok: true, error: '', denied: false });
  const a = feed('agy', AGY);
  assert.deepEqual(a.events, [
    { t: 'session', id: 'c-1' },
    { t: 'tool', name: 'edit_file', file: '/p/main.tex' },
    { t: 'delta', text: 'Tamam' },
    { t: 'delta', text: '.' },
  ]);
  // Not signed in: the message is the error, not an answer
  const out = feed('claude', [
    { type: 'assistant', message: { model: '<synthetic>', content: [{ type: 'text', text: 'Failed to authenticate' }] } },
    { type: 'result', subtype: 'success', is_error: true, result: 'Failed to authenticate' },
  ]);
  assert.deepEqual(out.events, []);
  assert.deepEqual(out.result, { ok: false, error: 'Failed to authenticate', denied: false });
  assert.equal(feed('agy', [{ event: 'result', result: { status: 'SUCCESS', response: '', denied_actions: [{}] } }]).result?.denied, true);
});

test('agent command: edits allowed, commands not, the conversation continued', () => {
  const bash = { file: '/bin/bash', args: ['-l'] };
  assert.equal(
    agentChatArgs(agentChoice('claude', 'haiku', undefined)!, bash, 's-1', 'linux')[2],
    'claude --model "$SYNTEX_AGENT_MODEL" --resume s-1 --permission-mode acceptEdits --disallowedTools "Bash,PowerShell" --output-format stream-json --verbose --include-partial-messages -p "$SYNTEX_AGENT_PROMPT"',
  );
  assert.equal(
    agentChatArgs(agentChoice('agy', undefined, undefined)!, bash, undefined, 'linux')[2],
    'agy --mode accept-edits --disable-slash-commands --output-format stream-json -p "$SYNTEX_AGENT_PROMPT"',
  );
  // Only an answer: no tool that could change a file
  assert.equal(
    agentChatArgs(agentChoice('claude', undefined, undefined)!, bash, 's-1', 'linux', true)[2],
    'claude --resume s-1 --tools "Read,Grep,Glob" --strict-mcp-config --output-format stream-json --verbose --include-partial-messages -p "$SYNTEX_AGENT_PROMPT"',
  );
  assert.equal(
    agentChatArgs(agentChoice('agy', undefined, undefined)!, bash, undefined, 'linux', true)[2],
    'agy --disable-slash-commands --output-format stream-json -p "$SYNTEX_AGENT_PROMPT"',
  );
  assert.throws(() => agentChatArgs(agentChoice('claude', undefined, undefined)!, bash, 'x; rm -rf ~', 'linux'), /Invalid conversation/);
  const pw = agentChatArgs(agentChoice('claude', undefined, undefined)!, { file: 'powershell.exe', args: ['-NoLogo'] }, undefined, 'win32');
  assert.match(pw[3], /^try \{ \[Console\]::OutputEncoding = .* -p \$p \}; exit \$LASTEXITCODE$/);
});

test('agent message: guidelines once, then the open file, the selection and the request', () => {
  const first = chatMessage({ message: ' -fix it ', main: 'main.tex', file: 'a.tex', selection: { text: 'abc', fromLine: 2, toLine: 3 } });
  assert.match(first, /^You work inside SynTeX/, 'never starts with "-", which would read as an option');
  assert.match(first, /main file is main\.tex/);
  assert.match(first, /open in the editor: a\.tex\n\nText selected in it \(lines 2–3\):\n<<<\nabc\n>>>\n\nRequest: -fix it$/);
  assert.equal(chatMessage({ message: 'more', session: 's' }), 'Request: more');
  assert.match(chatMessage({ message: 'more', session: 's', undone: true }), /^The author undid .*\n\nRequest: more$/);
  assert.throws(() => chatMessage({ message: ' ' }), /Write what/);
  assert.match(chatMessage({ message: 'why?', session: 's', answerOnly: true }), /^The author wants only an answer .*\n\nRequest: why\?$/);
  // What the conversation hasn't seen: the latest that fit, oldest first
  const turn = (n: number) => ({ question: `q${n}`, answer: 'x'.repeat(5000) });
  const later = chatMessage({ message: 'more', session: 's', earlier: [1, 2, 3, 4, 5, 6].map(turn) });
  assert.match(later, /^Earlier in the same chat box/);
  assert.deepEqual(later.match(/q\d/g), ['q4', 'q5', 'q6']);
  assert.ok(later.length < 7000);
});

test('snapshots: edited, created and deleted files', () => {
  const snap = (text: [string, string][], other: [string, string][] = []): Snapshot => ({ text: new Map(text), other: new Map(other) });
  assert.deepEqual(compareSnapshots(snap([['a', '1'], ['b', '1'], ['c', '1']], [['f.png', '1 1']]), snap([['a', '2'], ['b', '1'], ['d', '1']], [['f.png', '1 2']])), [
    { path: 'a', kind: 'edited', before: '1', after: '2' },
    { path: 'c', kind: 'deleted', before: '1' },
    { path: 'd', kind: 'created', after: '1' },
    { path: 'f.png', kind: 'edited' },
  ]);
});

/** A stand-in "claude" run by Node, so it's the same program on every system */
function standIn(): string {
  const bin = mkdtempSync(join(tmpdir(), 'syntex-chat-'));
  const js = join(bin, 'claude.mjs');
  writeFileSync(
    js,
    `import { writeFileSync, readFileSync, rmSync, appendFileSync } from 'node:fs';
const say = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
appendFileSync(${JSON.stringify(join(bin, 'args.txt'))}, JSON.stringify(process.argv.slice(2)) + '\\n');
const inFile = /\\.syntex\\/agent\\/\\S+\\.md/.exec(process.argv.at(-1));
if (inFile) writeFileSync(${JSON.stringify(join(bin, 'request.txt'))}, readFileSync(inFile[0]));
say({ type: 'system', subtype: 'init', session_id: 'sess-1' });
writeFileSync('main.tex', 'şeker\\n');
if (process.argv.at(-1).includes('SLOW')) setInterval(() => {}, 1000);
else {
  writeFileSync('new.tex', 'new');
  rmSync('old.tex');
  writeFileSync('notes.md', 'agent');
  say({ type: 'assistant', message: { content: [{ type: 'text', text: 'Değişti: ş ğ' }] } });
  say({ type: 'result', subtype: 'success', result: 'x' });
}
`,
  );
  if (process.platform === 'win32') {
    writeFileSync(join(bin, 'claude.ps1'), `& '${process.execPath}' '${js}' @args\nexit $LASTEXITCODE\n`);
    writeFileSync(join(bin, 'claude.cmd'), '@echo off\r\n'); // what "where" finds; PowerShell prefers the .ps1
    process.env.PATH = `${bin};${process.env.PATH}`;
  } else {
    writeFileSync(join(bin, 'claude'), `#!/bin/sh\nexec '${process.execPath}' '${js}' "$@"\n`);
    chmodSync(join(bin, 'claude'), 0o755);
    const shell = join(bin, 'fake-shell');
    writeFileSync(shell, `#!/bin/sh\nshift; shift\nPATH='${bin}:/usr/bin:/bin' exec /bin/sh -c "$1"\n`);
    chmodSync(shell, 0o755);
    process.env.SYNTEX_SHELL = shell;
  }
  return bin;
}

const read = (dir: string): Snapshot => ({
  text: new Map(readdirSync(dir).filter((f) => !f.startsWith('.')).map((f) => [f, readFileSync(join(dir, f), 'utf8')])),
  other: new Map(),
});

test('an agent works on the project: changes listed, kept in History and undone; it can be stopped', async (t) => {
  // PowerShell refuses scripts on some Windows set-ups; the command itself is tested in ai.test.ts
  if (process.platform === 'win32') {
    const policy = String(spawnSync('powershell.exe', ['-NoProfile', '-Command', 'Get-ExecutionPolicy'], { encoding: 'utf8' }).stdout).trim();
    if (['Restricted', 'AllSigned'].includes(policy)) return t.skip(`PowerShell runs no scripts here (${policy})`);
  }
  const bin = standIn();
  const dir = mkdtempSync(join(tmpdir(), 'syntex-proj-'));
  mkdirSync(join(dir, '.syntex'));
  const files = { 'main.tex': 'seker\n', 'old.tex': 'old', 'notes.md': 'mine' };
  for (const [f, s] of Object.entries(files)) writeFileSync(join(dir, f), s);

  const events: ChatEvent[] = [];
  for await (const e of agentChat(dir, { agent: 'claude', message: 'do it', session: 'sess-0' }, async () => read(dir))) {
    events.push(e);
    if (e.t === 'session') noteSave(dir, 'notes.md'); // the author saved this file meanwhile
  }
  assert.deepEqual(events.map((e) => e.t), ['run', 'session', 'delta', 'changes', 'done'], JSON.stringify(events));
  assert.deepEqual(events[2], { t: 'delta', text: 'Değişti: ş ğ' });
  const changes = events[3] as Extract<ChatEvent, { t: 'changes' }>;
  assert.deepEqual(changes.files.map((f) => `${f.kind} ${f.path}`), ['edited main.tex', 'created new.tex', 'edited notes.md', 'deleted old.tex']);
  const args = JSON.parse(readFileSync(join(bin, 'args.txt'), 'utf8').split('\n')[0]) as string[];
  assert.equal(args[args.indexOf('--resume') + 1], 'sess-0');
  assert.equal(args[args.indexOf('--disallowedTools') + 1], 'Bash,PowerShell');
  assert.ok((await listVersions(dir, 'main.tex')).some((v) => v.kind === 'agent'), 'the earlier text is in History');

  const { id } = events[0] as { id: string };
  await assert.rejects(undoChat(tmpdir(), id), /can't be undone/, 'only in its own project');
  assert.deepEqual(await undoChat(dir, id), { undone: ['main.tex', 'new.tex', 'old.tex'], skipped: ['notes.md'] });
  assert.equal(readFileSync(join(dir, 'main.tex'), 'utf8'), 'seker\n');
  assert.equal(readFileSync(join(dir, 'old.tex'), 'utf8'), 'old');
  assert.ok(!existsSync(join(dir, 'new.tex')));
  assert.equal(readFileSync(join(dir, 'notes.md'), 'utf8'), 'agent', 'left alone');
  await assert.rejects(undoChat(dir, id), /can't be undone/, 'only once');

  // Only an answer: a file the author saves meanwhile isn't listed as the agent's
  const answered: ChatEvent[] = [];
  for await (const e of agentChat(dir, { agent: 'claude', message: 'why?', answerOnly: true }, async () => read(dir))) {
    answered.push(e);
    if (e.t === 'session') for (const f of ['main.tex', 'new.tex', 'old.tex']) noteSave(dir, f);
  }
  assert.deepEqual(answered.map((e) => e.t), ['run', 'session', 'delta', 'done']);
  assert.match(readFileSync(join(bin, 'args.txt'), 'utf8').trim().split('\n').at(-1)!, /"--tools","Read,Grep,Glob"/);
  for (const [f, s] of Object.entries(files)) writeFileSync(join(dir, f), s);

  // Stopped while it's silent; what it changed so far is still listed
  const t0 = Date.now();
  const stopped: ChatEvent[] = [];
  for await (const e of agentChat(dir, { agent: 'claude', message: 'SLOW' }, async () => read(dir))) {
    stopped.push(e);
    if (e.t !== 'session') continue;
    await assert.rejects(agentChat(dir, { agent: 'claude', message: 'two' }, async () => read(dir)).next(), /already working/);
    setTimeout(() => stopChat(dir), 300);
  }
  assert.deepEqual(stopped.map((e) => e.t), ['run', 'session', 'changes', 'done']);
  assert.deepEqual(stopped.at(-1), { t: 'done', stopped: true });
  assert.ok(Date.now() - t0 < 10_000, 'stops at once');

  // Too long for a command line: handed over in a file, which is removed afterwards
  for (const [f, s] of Object.entries(files)) writeFileSync(join(dir, f), s);
  const long = `ş "quoted" \\ ${'ş'.repeat(7000)} end`;
  const choice = agentChoice('claude', undefined, undefined)!;
  if (await promptFits(choice, chatMessage({ message: long }))) {
    assert.notEqual(process.platform, 'win32'); // elsewhere a chat message always fits
    const big = await commandPrompt(choice, 'x'.repeat(200_000), dir);
    assert.match(big.prompt, /\.syntex\/agent\/\S+\.md/);
    await big.done();
  } else {
    const events2: ChatEvent[] = [];
    for await (const e of agentChat(dir, { agent: 'claude', message: long }, async () => read(dir))) events2.push(e);
    assert.deepEqual(events2.map((e) => e.t), ['run', 'session', 'delta', 'changes', 'done'], JSON.stringify(events2).slice(0, 500));
    assert.ok(readFileSync(join(bin, 'request.txt'), 'utf8').endsWith(`Request: ${long}`));
  }
  assert.deepEqual(readdirSync(join(dir, '.syntex', 'agent')), []);
});

test('agents whose output SynTeX can\'t read stay in the terminal', async () => {
  await assert.rejects(agentChat(tmpdir(), { agent: 'codex', message: 'x' }, async () => read(tmpdir())).next(), /start it in the terminal/);
});
