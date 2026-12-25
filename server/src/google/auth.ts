// Google sign-in: the "installed app" flow with a loopback redirect to SynTeX's own port and PKCE.
// The sign-in page opens in the system browser (Google blocks sign-in inside app windows).
// The refresh token stays in CONFIG_DIR/google.json (mode 0600) and is never sent to the interface.
import { createHash, randomBytes } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { writeJson } from '../jsonFile.ts';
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

/** Network failures (offline, no answer in time) are told apart from Google's answers. */
export class OfflineError extends Error {}

/** `what` failed before Google's whole answer arrived. */
export function offline(e: unknown): OfflineError {
  const err = e as Error;
  return new OfflineError(`Can't reach Google: ${err.name === 'TimeoutError' || err.name === 'AbortError' ? "it didn't answer in time" : err.message}`);
}

const TIMEOUT_MS = 30_000;

let cache: StoredToken | null | undefined;
let cacheGen = 0;

async function load(): Promise<StoredToken | null> {
  if (cache !== undefined) return cache;
  const gen = cacheGen;
  let loaded: StoredToken | null = null;
  try {
    const t = JSON.parse(await readFile(tokenFile(), 'utf8')) as StoredToken;
    loaded = t.refreshToken ? t : null;
  } catch {
    loaded = null;
  }
  if (cacheGen === gen && cache === undefined) cache = loaded;
  return cache ?? null;
}

let writing: Promise<unknown> = Promise.resolve();

/** One write after another, so the last one is what stays in the file. */
function save(t: StoredToken | null): Promise<void> {
  cacheGen++;
  cache = t;
  const file = tokenFile();
  const done = writing.then(() => (t ? writeJson(file, t) : rm(file, { force: true })));
  writing = done.catch(() => {});
  return done;
}

/** Clears a cached access token that Google rejected with 401 so the next call refreshes it. */
export function invalidateAccessToken(token: string) {
  if (cache && cache.accessToken === token) {
    cache = { ...cache, accessToken: undefined, expiresAt: 0 };
  }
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
  if (pending.size >= 100) pending.delete(pending.keys().next().value!);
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
  let res: Response;
  let text: string;
  try {
    res = await fetch(endpoints().token, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    text = await res.text();
  } catch (e) {
    throw offline(e);
  }
  let body = {} as TokenResponse;
  try {
    body = JSON.parse(text) as TokenResponse;
  } catch {
    if (res.ok) throw new HttpError(502, 'Google answered the sign-in request with something unexpected; try again.');
  }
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
  if (!p || Date.now() - p.at > 15 * 60_000) {
    throw new HttpError(400, 'This sign-in link has expired or was already used. Start again from SynTeX.');
  }
  const cfg = googleConfig();
  if (!cfg) throw new HttpError(400, 'Google isn\'t set up: enter the client ID in the Google Drive dialog.');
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
    // Without Drive access the connection is useless: don't keep it (nor revoke it, see disconnect).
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
        // A revoked or expired refresh token, or one made with another Google client: the user has to connect again.
        if (['invalid_grant', 'unauthorized_client'].includes((e as { oauthError?: string }).oauthError ?? '')) {
          if (cache === t) await save(null);
          throw new NotConnected('The Google connection has expired; connect again.');
        }
        throw e;
      }
      // Disconnected, or connected to another account, while Google answered: this token isn't wanted any more.
      if (cache !== t && cache !== undefined) {
        if (!cache?.accessToken) throw new NotConnected();
        return cache.accessToken;
      }
      await save({ ...t, accessToken: r.access_token, expiresAt: Date.now() + (r.expires_in - 60) * 1000, ...(r.refresh_token ? { refreshToken: r.refresh_token } : {}) });
      return r.access_token;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

/**
 * Signs out this computer by forgetting its token. The token isn't revoked with Google: revoking one
 * ends every sign-in the account has with SynTeX's Google project, on all its other computers too.
 */
export const disconnect = () => save(null);

/** For tests: forget the cached token so the file is read again. */
export function resetAuthCache() {
  cacheGen++;
  cache = undefined;
}
