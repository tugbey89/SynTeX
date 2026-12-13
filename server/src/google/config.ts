// Google client settings. The client id, secret and Picker API key come from the environment
// (SYNTEX_GOOGLE_CLIENT_ID, SYNTEX_GOOGLE_CLIENT_SECRET, SYNTEX_GOOGLE_API_KEY); the desktop
// build embeds them at build time (desktop/build.mjs). They're never written to the repository.
import { join } from 'node:path';
import { CONFIG_DIR } from '../paths.ts';

declare const __SYNTEX_GOOGLE_BUILTIN__: { clientId?: string; clientSecret?: string; apiKey?: string; appId?: string } | undefined;

const builtin = typeof __SYNTEX_GOOGLE_BUILTIN__ !== 'undefined' ? __SYNTEX_GOOGLE_BUILTIN__ : {};

export interface GoogleConfig {
  clientId: string;
  clientSecret: string;
  /** Browser API key for the Google Picker */
  apiKey: string;
  /** Cloud project number, for Picker's setAppId (the client id starts with it). */
  appId: string;
}

export function googleConfig(): GoogleConfig | null {
  const clientId = process.env.SYNTEX_GOOGLE_CLIENT_ID || builtin.clientId || '';
  const clientSecret = process.env.SYNTEX_GOOGLE_CLIENT_SECRET || builtin.clientSecret || '';
  if (!clientId) return null;
  return {
    clientId,
    clientSecret,
    apiKey: process.env.SYNTEX_GOOGLE_API_KEY || builtin.apiKey || '',
    appId: process.env.SYNTEX_GOOGLE_APP_ID || builtin.appId || (/^(\d+)-/.exec(clientId)?.[1] ?? ''),
  };
}

/**
 * drive.file (default): access only to files SynTeX created or the user picked; not a
 * "restricted" scope, so no verification and no weekly sign-in. SYNTEX_GOOGLE_SCOPE=drive asks for
 * the whole Drive instead, if co-authors turn out not to see files in a picked folder.
 */
export function driveScope(): string {
  return process.env.SYNTEX_GOOGLE_SCOPE === 'drive'
    ? 'https://www.googleapis.com/auth/drive'
    : 'https://www.googleapis.com/auth/drive.file';
}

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
    docs: test ? `${test}/docs/v1` : 'https://docs.googleapis.com/v1',
  };
}

export const tokenFile = () => process.env.SYNTEX_GOOGLE_TOKEN_FILE ?? join(CONFIG_DIR, 'google.json');

export const FOLDER_MIME = 'application/vnd.google-apps.folder';
export const DOC_MIME = 'application/vnd.google-apps.document';
