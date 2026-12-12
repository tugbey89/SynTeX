import Anthropic from '@anthropic-ai/sdk';
import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { HttpError } from '../paths.ts';

export const MODEL = 'claude-opus-5-5';

/**
 * Server-side fallback model: if a safety classifier rejects a request,
 * the API reruns the same request with a suitable model.
 */
export const FALLBACK = {
  betas: ['server-side-fallback-2026-07-01'],
  fallbacks: 'default' as const,
};

/** The API key is kept outside the repository, in the user's config folder. */
const SETTINGS_FILE = process.env.SYNTEX_SETTINGS ?? join(homedir(), '.config', 'syntex', 'settings.json');

interface Settings {
  anthropicApiKey?: string;
}

async function readSettings(): Promise<Settings> {
  try {
    return JSON.parse(await readFile(SETTINGS_FILE, 'utf8')) as Settings;
  } catch {
    return {};
  }
}

async function writeSettings(s: Settings) {
  await mkdir(dirname(SETTINGS_FILE), { recursive: true });
  await writeFile(SETTINGS_FILE, JSON.stringify(s, null, 2), { mode: 0o600 });
  await chmod(SETTINGS_FILE, 0o600);
}

export type CredentialSource = 'settings' | 'env' | 'profile' | null;

export async function credentialSource(): Promise<CredentialSource> {
  if ((await readSettings()).anthropicApiKey) return 'settings';
  if (process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN) return 'env';
  if (existsSync(join(homedir(), '.config', 'anthropic'))) return 'profile';
  return null;
}

export async function setApiKey(key: string | null) {
  const s = await readSettings();
  if (key) {
    const k = key.trim();
    if (!/^sk-ant-[A-Za-z0-9_-]{20,}$/.test(k)) throw new HttpError(400, 'This doesn\'t look like an Anthropic API key (it should start with sk-ant-…).');
    s.anthropicApiKey = k;
  } else delete s.anthropicApiKey;
  await writeSettings(s);
  cached = null;
}

let cached: Anthropic | null = null;

export async function getClient(): Promise<Anthropic> {
  if (cached) return cached;
  const src = await credentialSource();
  if (!src) {
    throw new HttpError(
      412,
      'Claude API not connected. Enter an API key in the "AI" settings or run `ant auth login` in a terminal.',
    );
  }
  const { anthropicApiKey } = await readSettings();
  // Without a key in settings, the SDK uses the environment variable or the `ant auth login` profile.
  cached = anthropicApiKey ? new Anthropic({ apiKey: anthropicApiKey }) : new Anthropic();
  return cached;
}

/** Turns SDK errors into messages to show the user. */
export function aiError(err: unknown): HttpError {
  if (err instanceof HttpError) return err;
  if (err instanceof Anthropic.AuthenticationError) return new HttpError(401, 'Invalid API key, or it has expired.');
  if (err instanceof Anthropic.PermissionDeniedError) return new HttpError(403, 'This API key doesn\'t have access to the model.');
  if (err instanceof Anthropic.RateLimitError) return new HttpError(429, 'API rate limit reached; try again shortly.');
  if (err instanceof Anthropic.BadRequestError) return new HttpError(400, `The Claude API rejected the request: ${err.message}`);
  if (err instanceof Anthropic.APIError) return new HttpError(502, `Claude API error (${err.status ?? 'connection'}): ${err.message}`);
  if (err instanceof Anthropic.APIConnectionError) return new HttpError(502, 'Couldn\'t connect to the Claude API; check your internet connection.');
  return new HttpError(500, (err as Error).message);
}

/** Checks why the response ended; refused or truncated responses become errors. */
export function checkStop(msg: { stop_reason: string | null }) {
  if (msg.stop_reason === 'refusal') throw new HttpError(422, 'Claude declined this request (safety refusal).');
  if (msg.stop_reason === 'max_tokens') throw new HttpError(422, 'The response hit the length limit; try with shorter text.');
}
