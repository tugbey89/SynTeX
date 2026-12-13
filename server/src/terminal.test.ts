import assert from 'node:assert/strict';
import { test } from 'node:test';
import { claudePrompt, claudeShellArgs, defaultShell, isSameOrigin } from './terminal.ts';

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

test('Claude Code: the prompt goes through an environment variable, never the command text', () => {
  const unix = claudeShellArgs({ file: '/bin/bash', args: ['-l'] }, 'linux');
  assert.deepEqual(unix.slice(0, 2), ['-l', '-c']);
  assert.equal(unix[2], `claude "$SYNTEX_CLAUDE_PROMPT"; exec '/bin/bash' -l`);
  assert.match(claudeShellArgs({ file: "/opt/it's/zsh", args: ['-l'] }, 'linux')[2], /exec '\/opt\/it'\\''s\/zsh' -l$/);
  assert.deepEqual(claudeShellArgs({ file: 'powershell.exe', args: ['-NoLogo'] }, 'win32'), ['-NoLogo', '-NoExit', '-Command', '& claude $env:SYNTEX_CLAUDE_PROMPT']);

  const p = claudePrompt(
    'paper/main.tex',
    [
      { severity: 'error', file: 'paper/main.tex', line: 12, message: 'Undefined control sequence' },
      { severity: 'warning', file: null, line: null, message: 'Object @figure.1 already defined.' },
    ],
    '/opt/bin/tectonic',
  );
  assert.match(p, /Main file: paper\/main\.tex/);
  assert.match(p, /- error: paper\/main\.tex:12: Undefined control sequence\n- warning: \(no file\): Object @figure\.1 already defined\./);
  assert.match(p, /"\/opt\/bin\/tectonic" --outdir \.syntex\/claude-build --keep-logs paper\/main\.tex/);
  assert.match(claudePrompt('main.tex', [], null), /Tectonic.*was not found/);
  const many = Array.from({ length: 70 }, (_, i) => ({ severity: 'warning' as const, file: null, line: null, message: `w${i}` }));
  assert.match(claudePrompt('main.tex', many, null), /- warning: \(no file\): w59\n- …and 10 more/);
});
