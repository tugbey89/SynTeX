import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentChoice, agentEnv, agentShellArgs, parseModelList } from './agents.ts';
import { agentPrompt, defaultShell, isSameOrigin } from './terminal.ts';

test('The terminal only accepts its own page as origin', () => {
  assert.ok(isSameOrigin('http://127.0.0.1:3001', '127.0.0.1:3001'));
  assert.ok(isSameOrigin('http://localhost:5173', 'localhost:5173'), 'the Vite dev server keeps the Host header');
  assert.ok(!isSameOrigin('https://evil.example', '127.0.0.1:3001'));
  assert.ok(!isSameOrigin('http://127.0.0.1:8080', '127.0.0.1:3001'), 'another local app');
  assert.ok(!isSameOrigin(undefined, '127.0.0.1:3001'));
  assert.ok(!isSameOrigin('null', '127.0.0.1:3001'));
  assert.ok(!isSameOrigin('file:///x.html', '127.0.0.1:3001'));
});

test('Default shell', () => {
  assert.deepEqual(defaultShell({ SHELL: '/usr/bin/zsh' }, 'linux'), { file: '/usr/bin/zsh', args: ['-l'] });
  assert.deepEqual(defaultShell({}, 'darwin'), { file: '/bin/bash', args: ['-l'] });
  assert.equal(defaultShell({}, 'win32').file, 'powershell.exe');
  assert.equal(defaultShell({ SYNTEX_SHELL: 'pwsh.exe' }, 'win32').file, 'pwsh.exe');
});

test('Agents: prompt, model and effort go through environment variables, never the command text', () => {
  const bash = { file: '/bin/bash', args: ['-l'] };
  const claude = agentChoice('claude', undefined, undefined)!;
  const unix = agentShellArgs(claude, bash, 'linux');
  assert.deepEqual(unix.slice(0, 2), ['-l', '-c']);
  assert.equal(unix[2], `claude "$SYNTEX_AGENT_PROMPT"; exec '/bin/bash' -l`);
  assert.match(agentShellArgs(claude, { file: "/opt/it's/zsh", args: ['-l'] }, 'linux')[2], /exec '\/opt\/it'\\''s\/zsh' -l$/);
  assert.deepEqual(agentShellArgs(claude, { file: 'powershell.exe', args: ['-NoLogo'] }, 'win32'), ['-NoLogo', '-NoExit', '-Command', '& claude $env:SYNTEX_AGENT_PROMPT']);

  const opus = agentChoice('claude', 'opus', 'high')!;
  assert.equal(agentShellArgs(opus, bash, 'linux')[2], `claude --model "$SYNTEX_AGENT_MODEL" --effort "$SYNTEX_AGENT_EFFORT" "$SYNTEX_AGENT_PROMPT"; exec '/bin/bash' -l`);
  assert.deepEqual(agentEnv(opus, 'fix it'), { SYNTEX_AGENT_PROMPT: 'fix it', SYNTEX_AGENT_MODEL: 'opus', SYNTEX_AGENT_EFFORT: 'high' });

  const agy = agentChoice('agy', 'gemini-4-neon-high', 'max')!;
  assert.equal(agentShellArgs(agy, bash, 'linux')[2], `agy --model "$SYNTEX_AGENT_MODEL" --effort "$SYNTEX_AGENT_EFFORT" -i "$SYNTEX_AGENT_PROMPT"; exec '/bin/bash' -l`);
  const codex = agentChoice('codex', 'gpt-5.2-codex', 'high')!;
  assert.equal(agentShellArgs(codex, bash, 'linux')[2], `codex -m "$SYNTEX_AGENT_MODEL" -c "model_reasoning_effort=$SYNTEX_AGENT_EFFORT" "$SYNTEX_AGENT_PROMPT"; exec '/bin/bash' -l`);
  assert.equal(agentShellArgs(codex, { file: 'pwsh.exe', args: [] }, 'win32')[2], '& codex -m "$env:SYNTEX_AGENT_MODEL" -c "model_reasoning_effort=$env:SYNTEX_AGENT_EFFORT" $env:SYNTEX_AGENT_PROMPT');

  // Unknown agents, odd model names and effort levels the agent doesn't take are refused or dropped
  assert.equal(agentChoice('rm', 'x', 'high'), null);
  assert.deepEqual(agentEnv(agentChoice('claude', 'opus; rm -rf ~', 'none')!, 'p'), { SYNTEX_AGENT_PROMPT: 'p' });
  assert.equal(agentChoice('gemini', 'gemini-pro', 'high')!.effort, undefined, 'Gemini CLI has no effort setting');

  assert.deepEqual(parseModelList('Fetching available models...\ngemini-4-neon-high\tGemini 4 Neon (High)\nclaude-opus-5-5-low\tClaude Opus 5.5 (Low)\n'), [
    { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' },
    { id: 'claude-opus-5-5-low', label: 'Claude Opus 5.5 (Low)' },
  ]);
});

test('Agent prompt', () => {
  const p = agentPrompt(
    'paper/main.tex',
    [
      { severity: 'error', file: 'paper/main.tex', line: 12, message: 'Undefined control sequence' },
      { severity: 'warning', file: null, line: null, message: 'Object @figure.1 already defined.' },
    ],
    '/opt/bin/tectonic',
  );
  assert.match(p, /Main file: paper\/main\.tex/);
  assert.match(p, /- error: paper\/main\.tex:12: Undefined control sequence\n- warning: \(no file\): Object @figure\.1 already defined\./);
  assert.match(p, /"\/opt\/bin\/tectonic" --outdir \.syntex\/agent-build --keep-logs paper\/main\.tex/);
  assert.match(agentPrompt('main.tex', [], null), /Tectonic.*was not found/);
  const many = Array.from({ length: 70 }, (_, i) => ({ severity: 'warning' as const, file: null, line: null, message: `w${i}` }));
  assert.match(agentPrompt('main.tex', many, null), /- warning: \(no file\): w59\n- …and 10 more/);
});
