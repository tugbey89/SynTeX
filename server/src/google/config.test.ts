import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

const tmp = mkdtempSync(join(tmpdir(), 'syntex-gclient-'));
process.env.SYNTEX_GOOGLE_CLIENT_FILE = join(tmp, 'google-client.json');
delete process.env.SYNTEX_GOOGLE_CLIENT_ID;
delete process.env.SYNTEX_GOOGLE_CLIENT_SECRET;

after(() => rmSync(tmp, { recursive: true, force: true }));

test('Google client settings saved from the interface: checked, private, environment wins', async () => {
  const { googleConfig, saveClientConfig } = await import('./config.ts');
  assert.equal(googleConfig(), null);
  await assert.rejects(saveClientConfig({ clientId: 'not-a-client', clientSecret: 'GOCSPX-abcdefghijkl' }), /client ID/);
  await assert.rejects(saveClientConfig({ clientId: '123-abc.apps.googleusercontent.com' }), /client secret/);

  const r = await saveClientConfig({ clientId: ' 123-abc.apps.googleusercontent.com\n', clientSecret: 'GOCSPX-abcdefghijkl' });
  assert.equal(r.clientChanged, false);
  if (process.platform !== 'win32') assert.equal(statSync(process.env.SYNTEX_GOOGLE_CLIENT_FILE!).mode & 0o777, 0o600);
  assert.deepEqual(googleConfig(), {
    clientId: '123-abc.apps.googleusercontent.com',
    clientSecret: 'GOCSPX-abcdefghijkl',
    source: 'file',
  });

  // An empty secret keeps the saved one; a new client id is reported
  const r2 = await saveClientConfig({ clientId: '456-def.apps.googleusercontent.com', clientSecret: '' });
  assert.equal(r2.clientChanged, true);
  const saved = JSON.parse(readFileSync(process.env.SYNTEX_GOOGLE_CLIENT_FILE!, 'utf8'));
  assert.equal(saved.clientSecret, 'GOCSPX-abcdefghijkl');
  assert.equal(saved.apiKey, undefined);

  process.env.SYNTEX_GOOGLE_CLIENT_ID = '789-env.apps.googleusercontent.com';
  process.env.SYNTEX_GOOGLE_CLIENT_SECRET = 'from-env-secret';
  assert.equal(googleConfig()!.source, 'env');
  assert.equal(googleConfig()!.clientSecret, 'from-env-secret');
  delete process.env.SYNTEX_GOOGLE_CLIENT_ID;
  delete process.env.SYNTEX_GOOGLE_CLIENT_SECRET;
});
