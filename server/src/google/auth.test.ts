import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

const tmp = mkdtempSync(join(tmpdir(), 'syntex-gauth-'));
process.env.SYNTEX_GOOGLE_TOKEN_FILE = join(tmp, 'google.json');
process.env.SYNTEX_GOOGLE_CLIENT_ID = '987654-test.apps.googleusercontent.com';
process.env.SYNTEX_GOOGLE_CLIENT_SECRET = 'not-secret';

after(() => rmSync(tmp, { recursive: true, force: true }));

test('Google sign-in: PKCE and state, token kept private, refreshed, revoked on disconnect', async () => {
  const { startFakeGoogle } = await import('./fake-google.ts');
  const fake = await startFakeGoogle();
  process.env.SYNTEX_GOOGLE_TEST_BASE = fake.url;
  try {
    const auth = await import('./auth.ts');
    const { googleConfig } = await import('./config.ts');
    assert.equal(googleConfig()!.appId, '987654', 'project number taken from the client id');
    assert.equal(await auth.account(), null);
    await assert.rejects(auth.accessToken(), /Not connected/);

    const url = new URL(auth.startSignIn('http://127.0.0.1:41731'));
    const q = url.searchParams;
    assert.equal(q.get('redirect_uri'), 'http://127.0.0.1:41731/api/google/callback');
    assert.equal(q.get('code_challenge_method'), 'S256');
    assert.equal(q.get('access_type'), 'offline');
    assert.match(q.get('scope')!, /drive\.file/);
    assert.ok(!q.get('scope')!.includes('auth/drive '), 'only drive.file by default');
    const state = q.get('state')!;

    await assert.rejects(auth.finishSignIn('good-code', 'forged-state'), /expired/);
    await assert.rejects(auth.finishSignIn('bad-code', state), /Bad code/);
    // A state can't be used twice
    await assert.rejects(auth.finishSignIn('good-code', state), /expired/);

    // Drive access unticked on Google's page: refused with an explanation, and the token revoked
    const state1 = new URL(auth.startSignIn('http://127.0.0.1:41731')).searchParams.get('state')!;
    await assert.rejects(auth.finishSignIn('no-drive-code', state1), /tick/);
    assert.ok(fake.tokenRequests.some((r) => r.revoked === 'refresh-nodrive'));
    assert.equal(await auth.account(), null);

    const state2 = new URL(auth.startSignIn('http://127.0.0.1:41731')).searchParams.get('state')!;
    const acct = await auth.finishSignIn('good-code', state2);
    assert.deepEqual(acct, { sub: 'u1', email: 'a@example.com', name: 'Ayşe' });
    assert.equal((await auth.account())!.driveAccess, true);
    const exchange = fake.tokenRequests.findLast((r) => r.grant_type === 'authorization_code')!;
    assert.ok(exchange.code_verifier && exchange.code_verifier.length >= 43);
    if (process.platform !== 'win32') assert.equal(statSync(process.env.SYNTEX_GOOGLE_TOKEN_FILE!).mode & 0o777, 0o600);
    assert.equal(await auth.accessToken(), 'test-token');

    // An expired access token is refreshed
    const stored = JSON.parse(readFileSync(process.env.SYNTEX_GOOGLE_TOKEN_FILE!, 'utf8'));
    const { writeFileSync } = await import('node:fs');
    writeFileSync(process.env.SYNTEX_GOOGLE_TOKEN_FILE!, JSON.stringify({ ...stored, expiresAt: Date.now() - 1 }));
    auth.resetAuthCache();
    assert.equal(await auth.accessToken(), 'fresh-token');

    await auth.disconnect();
    assert.ok(fake.tokenRequests.some((r) => r.revoked === 'refresh-1'));
    assert.ok(!existsSync(process.env.SYNTEX_GOOGLE_TOKEN_FILE!));
    assert.equal(await auth.account(), null);
  } finally {
    await fake.close();
  }
});
