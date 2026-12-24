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

test('Google sign-in: PKCE and state, token kept private, refreshed, forgotten on disconnect', async () => {
  const { startFakeGoogle } = await import('./fake-google.ts');
  const fake = await startFakeGoogle();
  process.env.SYNTEX_GOOGLE_TEST_BASE = fake.url;
  try {
    const auth = await import('./auth.ts');
    assert.equal(await auth.account(), null);
    await assert.rejects(auth.accessToken(), /Not connected/);

    const url = new URL(auth.startSignIn('http://127.0.0.1:41731'));
    const q = url.searchParams;
    assert.equal(q.get('redirect_uri'), 'http://127.0.0.1:41731/api/google/callback');
    assert.equal(q.get('code_challenge_method'), 'S256');
    assert.equal(q.get('access_type'), 'offline');
    assert.ok(q.get('scope')!.split(' ').includes('https://www.googleapis.com/auth/drive'), 'the whole Drive, to see co-authors\' files');
    assert.ok(!q.get('scope')!.includes('drive.file'));
    const state = q.get('state')!;

    await assert.rejects(auth.finishSignIn('good-code', 'forged-state'), /expired/);
    await assert.rejects(auth.finishSignIn('bad-code', state), /Bad code/);
    // A state can't be used twice
    await assert.rejects(auth.finishSignIn('good-code', state), /expired/);

    // Drive access unticked on Google's page: refused with an explanation
    const state1 = new URL(auth.startSignIn('http://127.0.0.1:41731')).searchParams.get('state')!;
    await assert.rejects(auth.finishSignIn('no-drive-code', state1), /tick/);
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

    // Disconnected while Google is still answering a refresh: stays disconnected
    writeFileSync(process.env.SYNTEX_GOOGLE_TOKEN_FILE!, JSON.stringify({ ...stored, expiresAt: Date.now() - 1 }));
    auth.resetAuthCache();
    let release = () => {};
    fake.hold = new Promise((r) => (release = r));
    const asked = fake.tokenRequests.length;
    const refreshed = assert.rejects(auth.accessToken(), /Not connected/);
    while (fake.tokenRequests.length === asked) await new Promise((r) => setTimeout(r, 5));
    await auth.disconnect();
    release();
    await refreshed;
    assert.ok(!existsSync(process.env.SYNTEX_GOOGLE_TOKEN_FILE!));
    assert.equal(await auth.account(), null);

    // A connection made with another Google client (e.g. one an earlier installer had built in): connect again
    writeFileSync(process.env.SYNTEX_GOOGLE_TOKEN_FILE!, JSON.stringify({ ...stored, refreshToken: 'other-client', expiresAt: Date.now() - 1 }));
    auth.resetAuthCache();
    await assert.rejects(auth.accessToken(), /connect again/);
    assert.equal(await auth.account(), null);

    // Offline: told apart from a refused token, and the connection is kept
    writeFileSync(process.env.SYNTEX_GOOGLE_TOKEN_FILE!, JSON.stringify({ ...stored, expiresAt: Date.now() - 1 }));
    auth.resetAuthCache();
    process.env.SYNTEX_GOOGLE_TEST_BASE = 'http://127.0.0.1:1';
    await assert.rejects(auth.accessToken(), auth.OfflineError);
    assert.ok(existsSync(process.env.SYNTEX_GOOGLE_TOKEN_FILE!));
    process.env.SYNTEX_GOOGLE_TEST_BASE = fake.url;
    assert.match(auth.offline(new DOMException('x', 'TimeoutError')).message, /didn't answer in time/);

    await auth.disconnect();
    assert.ok(!existsSync(process.env.SYNTEX_GOOGLE_TOKEN_FILE!));
    assert.equal(await auth.account(), null);
    // Revoking any token would sign the account out on its other computers as well
    assert.ok(!fake.tokenRequests.some((r) => r.revoked !== undefined), 'no token is revoked with Google');
  } finally {
    await fake.close();
  }
});
