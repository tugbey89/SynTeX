import Anthropic from '@anthropic-ai/sdk';
import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { HttpError } from '../paths.ts';

export const MODEL = 'claude-opus-5-5';

/**
 * Sunucu tarafı yedek model: güvenlik sınıflandırıcısı bir isteği reddederse
 * API aynı isteği uygun bir modelle yeniden çalıştırır.
 */
export const FALLBACK = {
  betas: ['server-side-fallback-2026-07-01'],
  fallbacks: 'default' as const,
};

/** API anahtarı depo dışında, kullanıcının yapılandırma klasöründe tutulur. */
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
    if (!/^sk-ant-[A-Za-z0-9_-]{20,}$/.test(k)) throw new HttpError(400, 'Bu bir Anthropic API anahtarına benzemiyor (sk-ant-… ile başlamalı).');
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
      'Claude API bağlantısı yok. "AI" ayarlarından bir API anahtarı gir ya da terminalde `ant auth login` çalıştır.',
    );
  }
  const { anthropicApiKey } = await readSettings();
  // Anahtar ayarlarda yoksa SDK ortam değişkenini ya da `ant auth login` profilini kullanır.
  cached = anthropicApiKey ? new Anthropic({ apiKey: anthropicApiKey }) : new Anthropic();
  return cached;
}

/** SDK hatalarını kullanıcıya gösterilecek Türkçe iletiye çevirir. */
export function aiError(err: unknown): HttpError {
  if (err instanceof HttpError) return err;
  if (err instanceof Anthropic.AuthenticationError) return new HttpError(401, 'API anahtarı geçersiz ya da süresi dolmuş.');
  if (err instanceof Anthropic.PermissionDeniedError) return new HttpError(403, 'Bu API anahtarının modele erişim izni yok.');
  if (err instanceof Anthropic.RateLimitError) return new HttpError(429, 'API kullanım sınırına ulaşıldı; biraz sonra tekrar dene.');
  if (err instanceof Anthropic.BadRequestError) return new HttpError(400, `Claude API isteği reddetti: ${err.message}`);
  if (err instanceof Anthropic.APIError) return new HttpError(502, `Claude API hatası (${err.status ?? 'bağlantı'}): ${err.message}`);
  if (err instanceof Anthropic.APIConnectionError) return new HttpError(502, 'Claude API\'ye bağlanılamadı; internet bağlantını kontrol et.');
  return new HttpError(500, (err as Error).message);
}

/** Yanıtın neden bittiğini denetler; reddedilen ya da kesilen yanıtlar hata olur. */
export function checkStop(msg: { stop_reason: string | null }) {
  if (msg.stop_reason === 'refusal') throw new HttpError(422, 'Claude bu isteği yanıtlamadı (güvenlik reddi).');
  if (msg.stop_reason === 'max_tokens') throw new HttpError(422, 'Yanıt uzunluk sınırında kesildi; daha kısa bir metinle dene.');
}
