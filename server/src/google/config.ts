// Google client settings: the OAuth client id and secret. In order:
//   1. SYNTEX_GOOGLE_CLIENT_ID and SYNTEX_GOOGLE_CLIENT_SECRET in the environment,
//   2. CONFIG_DIR/google-client.json (mode 0600), saved from the Google Drive dialog,
//   3. values the desktop build embedded at build time (desktop/build.mjs).
// They're never written to the repository, and the secret is never sent to the interface.
import { readFileSync } from 'node:fs';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { CONFIG_DIR, HttpError } from '../paths.ts';

declare const __SYNTEX_GOOGLE_BUILTIN__: { clientId?: string; clientSecret?: string } | undefined;

const builtin = typeof __SYNTEX_GOOGLE_BUILTIN__ !== 'undefined' ? __SYNTEX_GOOGLE_BUILTIN__ : {};

export interface GoogleConfig {
  clientId: string;
  clientSecret: string;
  /** Where the client id came from */
  source: 'env' | 'file' | 'builtin';
}

export const clientFile = () => process.env.SYNTEX_GOOGLE_CLIENT_FILE ?? join(CONFIG_DIR, 'google-client.json');

interface SavedClient {
  clientId?: string;
  clientSecret?: string;
}

function savedClient(): SavedClient {
  try {
    return JSON.parse(readFileSync(clientFile(), 'utf8')) as SavedClient;
  } catch {
    return {};
  }
}

export function googleConfig(): GoogleConfig | null {
  const file = savedClient();
  const env = process.env.SYNTEX_GOOGLE_CLIENT_ID;
  const source = env ? 'env' : file.clientId ? 'file' : builtin.clientId ? 'builtin' : null;
  if (!source) return null;
  const from = source === 'env' ? { clientId: env, clientSecret: process.env.SYNTEX_GOOGLE_CLIENT_SECRET } : source === 'file' ? file : builtin;
  return { clientId: from.clientId!, clientSecret: from.clientSecret ?? '', source };
}

/**
 * Saves the client settings entered in the interface. Spaces picked up when copying are removed;
 * an empty secret keeps the saved one, so the secret never has to be shown again.
 */
export async function saveClientConfig(input: SavedClient): Promise<{ clientChanged: boolean }> {
  const clean = (v: unknown) => (typeof v === 'string' ? v.replace(/\s+/g, '') : '');
  const old = savedClient();
  const clientId = clean(input.clientId) || old.clientId || '';
  const clientSecret = clean(input.clientSecret) || old.clientSecret || '';
  if (!/^\d+-[a-z0-9]+\.apps\.googleusercontent\.com$/.test(clientId)) {
    throw new HttpError(400, 'The client ID should look like 123456789-abc….apps.googleusercontent.com');
  }
  if (!/^[\x21-\x7e]{10,}$/.test(clientSecret)) throw new HttpError(400, 'Enter the client secret (it usually starts with GOCSPX-)');
  await mkdir(dirname(clientFile()), { recursive: true });
  await writeFile(clientFile(), JSON.stringify({ clientId, clientSecret }, null, 2), { mode: 0o600 });
  await chmod(clientFile(), 0o600);
  return { clientChanged: !!old.clientId && old.clientId !== clientId };
}

/**
 * The whole Drive: SynTeX has to see every file in a shared project folder, including the ones
 * co-authors add (drive.file would only show files this account created or picked one by one).
 * It's a "restricted" scope: unverified, a published app shows Google's "unverified app" screen
 * once at sign-in and is limited to 100 users.
 */
export const driveScope = () => 'https://www.googleapis.com/auth/drive';

export const SCOPES = () => ['openid', 'email', 'profile', driveScope()];

/** Where Google's endpoints are; SYNTEX_GOOGLE_TEST_BASE points them all at a fake server in tests. */
export function endpoints() {
  const test = process.env.SYNTEX_GOOGLE_TEST_BASE;
  return {
    auth: test ? `${test}/oauth/auth` : 'https://accounts.google.com/o/oauth2/v2/auth',
    token: test ? `${test}/oauth/token` : 'https://oauth2.googleapis.com/token',
    revoke: test ? `${test}/oauth/revoke` : 'https://oauth2.googleapis.com/revoke',
    drive: test ? `${test}/drive/v3` : 'https://www.googleapis.com/drive/v3',
    upload: test ? `${test}/upload/drive/v3` : 'https://www.googleapis.com/upload/drive/v3',
  };
}

export const tokenFile = () => process.env.SYNTEX_GOOGLE_TOKEN_FILE ?? join(CONFIG_DIR, 'google.json');

export const FOLDER_MIME = 'application/vnd.google-apps.folder';
/** Google Docs: earlier versions of SynTeX kept text files as Docs; they're converted to plain files. */
export const DOC_MIME = 'application/vnd.google-apps.document';
