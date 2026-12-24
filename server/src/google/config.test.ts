import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { parseGoogleClient } from '../../../shared/googleClient.ts';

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
  // Also the first time: a connection may be left from an installer that had client settings built in
  assert.equal(r.clientChanged, true);
  assert.equal((await saveClientConfig({ clientId: '123-abc.apps.googleusercontent.com', clientSecret: '' })).clientChanged, false);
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

test('client settings are read from the file Google Cloud downloads, or SynTeX\'s own', () => {
  const client = { clientId: '123-abc.apps.googleusercontent.com', clientSecret: 'GOCSPX-abcdefghijkl' };
  const google = { client_id: client.clientId, project_id: 'p', client_secret: client.clientSecret, redirect_uris: ['http://localhost'] };
  assert.deepEqual(parseGoogleClient(JSON.stringify({ installed: google })), client);
  assert.deepEqual(parseGoogleClient(`\ufeff${JSON.stringify(client)}`), client);
  assert.throws(() => parseGoogleClient(JSON.stringify({ web: google })), /Desktop app/);
  assert.throws(() => parseGoogleClient(JSON.stringify({ installed: { client_id: client.clientId } })), /no client secret/);
  assert.throws(() => parseGoogleClient('{"type":"service_account"}'), /no client ID/);
  for (const bad of ['', 'not json', 'null', '"text"']) assert.throws(() => parseGoogleClient(bad), /isn't the JSON file/);
});
