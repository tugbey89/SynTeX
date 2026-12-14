// Google sign-in: the "installed app" flow with a loopback redirect to SynTeX's own port and PKCE.
// The sign-in page opens in the system browser (Google blocks sign-in inside app windows).
// The refresh token stays in CONFIG_DIR/google.json (mode 0600) and is never sent to the interface.
import { createHash, randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { HttpError } from '../paths.ts';
import { SCOPES, driveScope, endpoints, googleConfig, tokenFile } from './config.ts';

interface StoredToken {
  refreshToken: string;
  accessToken?: string;
  /** ms since epoch */
  expiresAt?: number;
  /** Google account's permanent id ("sub"), name and e-mail */
  sub: string;
  email: string;
  name: string;
  scope?: string;
}

export interface GoogleAccount {
  sub: string;
  email: string;
  name: string;
  /** Google granted access to Drive files (the user may untick it on Google's consent page) */
  driveAccess?: boolean;
}

/** Whether a granted scope list includes Drive access; Google may leave it out of older answers. */
const grantsDrive = (scope: string | undefined) => scope === undefined || scope.split(' ').includes(driveScope());

export const NO_DRIVE_ACCESS =
  'Google didn\'t give SynTeX access to Drive files. Connect again and, on Google\'s page, tick "See, edit, create and delete all of your Google Drive files".';

/** A connection made by an earlier SynTeX that asked only for the files it created or was shown. */
export const NEEDS_WHOLE_DRIVE =
  'SynTeX now needs access to your whole Google Drive, to see the files co-authors add to a shared project. Open ☁ Drive and connect again.';

let cache: StoredToken | null | undefined;

async function load(): Promise<StoredToken | null> {
  if (cache !== undefined) return cache;
  try {
    const t = JSON.parse(await readFile(tokenFile(), 'utf8')) as StoredToken;
    cache = t.refreshToken ? t : null;
  } catch {
    cache = null;
  }
  return cache;
}

async function save(t: StoredToken | null) {
  cache = t;
  if (!t) {
    await rm(tokenFile(), { force: true });
    return;
  }
  await mkdir(dirname(tokenFile()), { recursive: true });
  await writeFile(tokenFile(), JSON.stringify(t, null, 2), { mode: 0o600 });
  await chmod(tokenFile(), 0o600);
}

export async function account(): Promise<GoogleAccount | null> {
  const t = await load();
  return t ? { sub: t.sub, email: t.email, name: t.name, driveAccess: grantsDrive(t.scope) } : null;
}

// --- Sign-in --------------------------------------------------------------

/** Sign-ins started but not finished: state → PKCE verifier and redirect address. */
const pending = new Map<string, { verifier: string; redirectUri: string; at: number }>();
const base64url = (b: Buffer) => b.toString('base64url');

/** The Google sign-in address; `origin` is the address SynTeX is reached at (http://127.0.0.1:port). */
export function startSignIn(origin: string): string {
  const cfg = googleConfig();
  if (!cfg) throw new HttpError(400, 'Google isn\'t set up: enter the client ID in the Google Drive dialog (see the README).');
  for (const [k, v] of pending) if (Date.now() - v.at > 15 * 60_000) pending.delete(k);
  const state = base64url(randomBytes(24));
  const verifier = base64url(randomBytes(48));
  const redirectUri = `${origin}/api/google/callback`;
  pending.set(state, { verifier, redirectUri, at: Date.now() });
  const q = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: SCOPES().join(' '),
    state,
    code_challenge: base64url(createHash('sha256').update(verifier).digest()),
    code_challenge_method: 'S256',
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
  });
  return `${endpoints().auth}?${q}`;
}

interface TokenResponse {
  access_token: string;
  expires_in: number;
  refresh_token?: string;
  id_token?: string;
  scope?: string;
  error?: string;
  error_description?: string;
}

async function tokenRequest(params: Record<string, string>): Promise<TokenResponse> {
  const res = await fetch(endpoints().token, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params),
  });
  const body = (await res.json().catch(() => ({}))) as TokenResponse;
  if (!res.ok || body.error) {
    const err = new HttpError(res.status === 400 || res.status === 401 ? 401 : 502, `Google: ${body.error_description ?? body.error ?? `HTTP ${res.status}`}`);
    (err as HttpError & { oauthError?: string }).oauthError = body.error;
    throw err;
  }
  return body;
}

/** The id token's claims. It comes straight from Google's token endpoint over HTTPS, so it isn't verified again. */
function claims(idToken: string | undefined): { sub?: string; email?: string; name?: string } {
  try {
    return JSON.parse(Buffer.from(idToken!.split('.')[1], 'base64url').toString('utf8'));
  } catch {
    return {};
  }
}

/** Finishes sign-in with the code Google sent to the callback. */
export async function finishSignIn(code: string, state: string): Promise<GoogleAccount> {
  const p = pending.get(state);
  pending.delete(state);
  if (!p) throw new HttpError(400, 'This sign-in link has expired or was already used. Start again from SynTeX.');
  const cfg = googleConfig()!;
  const t = await tokenRequest({
    code,
    client_id: cfg.clientId,
    ...(cfg.clientSecret ? { client_secret: cfg.clientSecret } : {}),
    redirect_uri: p.redirectUri,
    grant_type: 'authorization_code',
    code_verifier: p.verifier,
  });
  if (!t.refresh_token) throw new HttpError(502, 'Google didn\'t return a refresh token; try connecting again.');
  const c = claims(t.id_token);
  if (!c.sub) throw new HttpError(502, 'Google didn\'t say which account signed in.');
  if (!grantsDrive(t.scope)) {
    // Without Drive access the connection is useless: don't keep it.
    await revoke(t.refresh_token);
    throw new HttpError(400, NO_DRIVE_ACCESS);
  }
  await save({
    refreshToken: t.refresh_token,
    accessToken: t.access_token,
    expiresAt: Date.now() + (t.expires_in - 60) * 1000,
    sub: c.sub,
    email: c.email ?? '',
    name: c.name ?? c.email ?? '',
    scope: t.scope,
  });
  return { sub: c.sub, email: c.email ?? '', name: c.name ?? '' };
}

/** Error for requests that need a Google connection. */
export class NotConnected extends HttpError {
  constructor(message = 'Not connected to Google') {
    super(401, message);
  }
}

let refreshing: Promise<string> | null = null;

/** A valid access token, refreshed when it's about to expire. */
export async function accessToken(): Promise<string> {
  const t = await load();
  if (!t) throw new NotConnected();
  if (t.accessToken && (t.expiresAt ?? 0) > Date.now()) return t.accessToken;
  refreshing ??= (async () => {
    try {
      const cfg = googleConfig();
      if (!cfg) throw new NotConnected('Google isn\'t set up: enter the client ID in the Google Drive dialog');
      let r: TokenResponse;
      try {
        r = await tokenRequest({
          refresh_token: t.refreshToken,
          client_id: cfg.clientId,
          ...(cfg.clientSecret ? { client_secret: cfg.clientSecret } : {}),
          grant_type: 'refresh_token',
        });
      } catch (e) {
        // A revoked or expired refresh token: the user has to connect again.
        if ((e as { oauthError?: string }).oauthError === 'invalid_grant') {
          await save(null);
          throw new NotConnected('The Google connection has expired; connect again.');
        }
        throw e;
      }
      await save({ ...t, accessToken: r.access_token, expiresAt: Date.now() + (r.expires_in - 60) * 1000, ...(r.refresh_token ? { refreshToken: r.refresh_token } : {}) });
      return r.access_token;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

/** Forgets the token after revoking it with Google (revoking is best effort when offline). */
export async function disconnect() {
  const t = await load();
  if (t) await revoke(t.refreshToken);
  await save(null);
}

async function revoke(token: string) {
  await fetch(endpoints().revoke, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token }),
  }).catch(() => {});
}

/** For tests: forget the cached token so the file is read again. */
export function resetAuthCache() {
  cache = undefined;
}
