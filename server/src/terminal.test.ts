import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultShell, isSameOrigin } from './terminal.ts';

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
