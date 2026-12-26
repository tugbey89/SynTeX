import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentChoice, agentEnv, agentPrintArgs, agentShellArgs, fitsCommandLine, groupByLevel, parseModelList, programsFrom } from './agents.ts';
import { defaultShell, isSameOrigin, selectionPrompt } from './terminal.ts';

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
  const ps = agentShellArgs(claude, { file: 'powershell.exe', args: ['-NoLogo'] }, 'win32');
  assert.deepEqual(ps.slice(0, 3), ['-NoLogo', '-NoExit', '-Command']);
  // The prompt, escaped for a program's command line (Windows PowerShell drops its quotes otherwise)
  assert.match(ps[3], /^& \{ \$p = \$env:SYNTEX_AGENT_PROMPT; \$c = Get-Command claude .*\$PSNativeCommandArgumentPassing = 'Legacy'.*; & claude \$p \}$/);

  const opus = agentChoice('claude', 'opus', 'high')!;
  assert.equal(agentShellArgs(opus, bash, 'linux')[2], `claude --model "$SYNTEX_AGENT_MODEL" --effort "$SYNTEX_AGENT_EFFORT" "$SYNTEX_AGENT_PROMPT"; exec '/bin/bash' -l`);
  assert.deepEqual(agentEnv(opus, 'fix it'), { SYNTEX_AGENT_PROMPT: 'fix it', SYNTEX_AGENT_MODEL: 'opus', SYNTEX_AGENT_EFFORT: 'high' });

  const agy = agentChoice('agy', 'claude-opus-5-5', 'high')!;
  assert.equal(agentShellArgs(agy, bash, 'linux')[2], `agy --model "$SYNTEX_AGENT_MODEL" --effort "$SYNTEX_AGENT_EFFORT" -i "$SYNTEX_AGENT_PROMPT"; exec '/bin/bash' -l`);
  const codex = agentChoice('codex', 'gpt-5.2-codex', 'high')!;
  assert.equal(agentShellArgs(codex, bash, 'linux')[2], `codex -m "$SYNTEX_AGENT_MODEL" -c "model_reasoning_effort=$SYNTEX_AGENT_EFFORT" "$SYNTEX_AGENT_PROMPT"; exec '/bin/bash' -l`);
  assert.match(agentShellArgs(codex, { file: 'pwsh.exe', args: [] }, 'win32')[2], /; & codex -m "\$env:SYNTEX_AGENT_MODEL" -c "model_reasoning_effort=\$env:SYNTEX_AGENT_EFFORT" \$p \}$/);

  // Unknown agents, odd model names and effort levels the agent doesn't take are refused or dropped
  assert.equal(agentChoice('rm', 'x', 'high'), null);
  assert.deepEqual(agentEnv(agentChoice('claude', 'opus; rm -rf ~', 'none')!, 'p'), { SYNTEX_AGENT_PROMPT: 'p' });
  assert.equal(agentChoice('gemini', 'gemini-pro', 'high')!.effort, undefined, 'Gemini CLI has no effort setting');

  assert.deepEqual(parseModelList('Fetching available models...\ngemini-4-neon-high\tGemini 4 Neon (High)\nclaude-opus-5-5-low\tClaude Opus 5.5 (Low)\n'), [
    { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' },
    { id: 'claude-opus-5-5-low', label: 'Claude Opus 5.5 (Low)' },
  ]);
});

test('Agents: found by their programs, and prompts too long for a command line', () => {
  const found = programsFrom('C:\\Users\\a\\npm\\codex\r\nC:\\Users\\a\\npm\\codex.cmd\r\nC:\\Users\\a\\.local\\bin\\claude.exe\r\n', true);
  assert.deepEqual([...found.keys()].sort(), ['claude', 'codex']);
  assert.equal(found.get('claude'), 'C:\\Users\\a\\.local\\bin\\claude.exe');
  assert.deepEqual([...programsFrom('claude\nagy\n', false).keys()].sort(), ['agy', 'claude']);
  assert.equal(programsFrom('', true).size, 0);

  assert.ok(fitsCommandLine('x'.repeat(25_000), 'C:\\claude.exe', 'win32'));
  assert.ok(!fitsCommandLine('"'.repeat(25_000), 'C:\\claude.exe', 'win32'), 'quotes count twice');
  assert.ok(!fitsCommandLine('x'.repeat(8000), 'C:\\npm\\claude.cmd', 'win32'), 'a script has less room');
  assert.ok(fitsCommandLine('x'.repeat(90_000), 'claude', 'linux'));
  assert.ok(!fitsCommandLine('ş'.repeat(90_000), 'claude', 'linux'));
});

test('Agents: started on their own, and Antigravity models with their levels', () => {
  const bash = { file: '/bin/bash', args: ['-l'] };
  const opus = agentChoice('claude', 'opus', 'max')!;
  assert.equal(agentShellArgs(opus, bash, 'linux', false)[2], `claude --model "$SYNTEX_AGENT_MODEL" --effort "$SYNTEX_AGENT_EFFORT"; exec '/bin/bash' -l`);
  assert.equal(agentShellArgs(agentChoice('agy', undefined, undefined)!, bash, 'linux', false)[2], `agy; exec '/bin/bash' -l`, 'no -i without a prompt');
  assert.deepEqual(agentShellArgs(agentChoice('claude', undefined, undefined)!, { file: 'pwsh.exe', args: [] }, 'win32', false), ['-NoExit', '-Command', '& claude']);
  assert.deepEqual(agentEnv(opus), { SYNTEX_AGENT_MODEL: 'opus', SYNTEX_AGENT_EFFORT: 'max' });

  // agy falls back to its default model when a name ending in a level gets a different --effort
  assert.equal(agentChoice('agy', 'claude-opus-5-5-high', 'low')!.effort, undefined);
  assert.equal(agentChoice('agy', 'claude-opus-5-5', 'low')!.effort, 'low');
  assert.equal(agentChoice('agy', 'gemini-pro-orchestrator', 'low')!.effort, 'low');

  const levels = ['none', 'low', 'medium', 'high', 'xhigh', 'max'];
  assert.deepEqual(
    groupByLevel(
      parseModelList(
        'gemini-4-neon-high\tGemini 4 Neon (High)\ngemini-4-neon-xhigh\tGemini 4 Neon (XHigh)\ngemini-4-neon-low\tGemini 4 Neon (Low)\n' +
          'gemini-pro-orchestrator\tOrchestrator (Carbon)\nclaude-opus-5-5-medium\tClaude Opus 5.5 (Medium)\n',
      ),
      levels,
    ),
    [
      { id: 'gemini-4-neon', label: 'Gemini 4 Neon', efforts: ['low', 'high', 'xhigh'] },
      { id: 'gemini-pro-orchestrator', label: 'Orchestrator (Carbon)', efforts: [] },
      { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', efforts: ['medium'] },
    ],
  );
});

test('Selection prompt', () => {
  const task = { file: 'sections/intro.tex', fromLine: 4, toLine: 6, text: 'Carbon nitrides are\nused.', instruction: '  make it more formal ', main: 'main.tex' };
  const p = selectionPrompt(task, '/opt/bin/tectonic');
  assert.match(p, /File: sections\/intro\.tex \(lines 4–6\)/);
  assert.match(p, /<<<\nCarbon nitrides are\nused\.\n>>>/);
  assert.match(p, /Request: make it more formal\n/);
  assert.match(p, /--keep-logs main\.tex/);
  assert.match(selectionPrompt({ ...task, toLine: 4 }, null), /\(line 4\)/);
  assert.match(selectionPrompt({ ...task, main: undefined }, '/opt/bin/tectonic'), /Compiling to check is optional/);
  assert.match(selectionPrompt({ ...task, text: 'x'.repeat(20010) }, null), /x\n\[…cut: the selection is longer\]/);
});

test('Agents in print mode (AI options run through an agent)', () => {
  const bash = { file: '/bin/bash', args: ['-l'] };
  assert.deepEqual(agentPrintArgs(agentChoice('claude', 'haiku', 'low')!, bash, 'linux'), [
    '-l',
    '-c',
    'claude --model "$SYNTEX_AGENT_MODEL" --effort "$SYNTEX_AGENT_EFFORT" --tools "Read" --strict-mcp-config --output-format text --no-session-persistence -p "$SYNTEX_AGENT_PROMPT"',
  ]);
  assert.equal(
    agentPrintArgs(agentChoice('agy', 'gemini-4-hydrogen', 'medium')!, bash, 'linux')[2],
    'agy --model "$SYNTEX_AGENT_MODEL" --effort "$SYNTEX_AGENT_EFFORT" --output-format text --disable-slash-commands -p "$SYNTEX_AGENT_PROMPT"',
  );
  assert.equal(agentPrintArgs(agentChoice('codex', 'gpt-5.2-codex', undefined)!, bash, 'linux')[2], 'codex exec --skip-git-repo-check -m "$SYNTEX_AGENT_MODEL" "$SYNTEX_AGENT_PROMPT"');
  assert.equal(agentPrintArgs(agentChoice('gemini', undefined, undefined)!, bash, 'linux')[2], 'gemini -p "$SYNTEX_AGENT_PROMPT"');
  const pw = agentPrintArgs(agentChoice('claude', undefined, undefined)!, { file: 'powershell.exe', args: ['-NoLogo'] }, 'win32');
  assert.deepEqual(pw.slice(0, 3), ['-NoLogo', '-NonInteractive', '-Command']);
  assert.match(pw[3], /; & claude --tools "Read" --strict-mcp-config --output-format text --no-session-persistence -p \$p \}; exit \$LASTEXITCODE$/);
});
