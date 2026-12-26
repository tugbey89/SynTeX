import Anthropic from '@anthropic-ai/sdk';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { agentChoice, splitLevel } from '../agents.ts';
import { writeJson } from '../jsonFile.ts';
import { CONFIG_DIR, HttpError } from '../paths.ts';

export type Provider = 'anthropic' | 'openai' | 'gemini';
export const PROVIDERS: Provider[] = ['anthropic', 'openai', 'gemini'];

export const PROVIDER_NAMES: Record<Provider, string> = {
  anthropic: 'Claude API',
  openai: 'OpenAI API',
  gemini: 'Gemini API',
};

/** Models offered in the settings; prices per million tokens (input / output). */
export const MODELS = [
  {
    id: 'claude-fable-5-2',
    provider: 'anthropic',
    name: 'Claude Fable 5.2',
    price: '$8 / $40',
    note: 'Most capable; slowest and most expensive. For demanding journal reviews.',
    freeTier: false,
    serverFallback: true,
  },
  {
    id: 'claude-opus-5-5',
    provider: 'anthropic',
    name: 'Claude Opus 5.5',
    price: '$4 / $20',
    note: 'Balanced and strong; a good default for fixing errors and reviews.',
    freeTier: false,
    serverFallback: true,
  },
  {
    id: 'claude-sonnet-5-5',
    provider: 'anthropic',
    name: 'Claude Sonnet 5.5',
    price: '$2 / $10',
    note: 'Faster, half the price of Opus; good for the writing assistant.',
    freeTier: false,
    serverFallback: true,
  },
  {
    id: 'claude-haiku-5-5',
    provider: 'anthropic',
    name: 'Claude Haiku 5.5',
    price: '$0.10 / $0.50',
    note: 'Very cheap and fast; for simple edits such as grammar or shortening.',
    // Haiku 5.5 has no server-side fallback on refusal
    freeTier: false,
    serverFallback: false,
  },
  {
    id: 'gpt-6.3-astra',
    provider: 'openai',
    name: 'GPT-6.3 Astra',
    price: '$8 / $40',
    note: 'OpenAI\'s flagship; for demanding journal reviews.',
    freeTier: false,
    serverFallback: false,
  },
  {
    id: 'gpt-6.2-sol',
    provider: 'openai',
    name: 'GPT-6.2 Sol',
    price: '$2 / $10',
    note: 'OpenAI\'s everyday model; balances quality and cost.',
    freeTier: false,
    serverFallback: false,
  },
  {
    id: 'gpt-6.1-terra',
    provider: 'openai',
    name: 'GPT-6.1 Terra',
    price: '$1 / $5',
    note: 'Fast and cheaper; fine for the writing assistant.',
    freeTier: false,
    serverFallback: false,
  },
  {
    id: 'gpt-6-luna',
    provider: 'openai',
    name: 'GPT-6 Luna',
    price: '$0.10 / $0.50',
    note: 'Smallest and cheapest; for grammar or shortening.',
    freeTier: false,
    serverFallback: false,
  },
  {
    id: 'gemini-4-carbon',
    provider: 'gemini',
    name: 'Gemini 4 Carbon',
    price: '$4 / $20',
    note: 'Google\'s strongest reasoning model; for journal reviews.',
    freeTier: false,
    serverFallback: false,
  },
  {
    id: 'gemini-4-neon',
    provider: 'gemini',
    name: 'Gemini 4 Neon',
    price: '$3 / $15',
    note: 'Fast frontier model; good for fixing errors and reviews.',
    freeTier: false,
    serverFallback: false,
  },
  {
    id: 'gemini-4-hydrogen',
    provider: 'gemini',
    name: 'Gemini 4 Hydrogen',
    price: '$1.50 / $7.50',
    note: 'Efficient and fast; good for the writing assistant.',
    /** Also on the provider's free tier (Gemini: AI Studio key on a project without billing) */
    freeTier: true,
    serverFallback: false,
  },
  {
    id: 'gemini-3.8-flash',
    provider: 'gemini',
    name: 'Gemini 3.8 Flash',
    price: '$0.75 / $3.75',
    note: 'Cheap and fast (introductory price until 31 Dec 2026, then $1.50 / $7.50).',
    /** Also on the provider's free tier (Gemini: AI Studio key on a project without billing) */
    freeTier: true,
    serverFallback: false,
  },
] as const satisfies readonly { id: string; provider: Provider; name: string; price: string; note: string; freeTier: boolean; serverFallback: boolean }[];

export type ModelId = (typeof MODELS)[number]['id'];
export type AiTask = 'fix' | 'rewrite' | 'review';
export const AI_TASKS: AiTask[] = ['fix', 'rewrite', 'review'];

export const DEFAULT_MODEL: ModelId = 'claude-opus-5-5';

/**
 * Each AI option the user can route on its own: the writing assistant's actions, questions
 * about the project, checking citations, fixing compile problems and the journal review.
 */
export type AiSlot = 'polish' | 'grammar' | 'shorten' | 'translate' | 'custom' | 'ask' | 'cite' | 'fix' | 'review';
export const AI_SLOTS: AiSlot[] = ['polish', 'grammar', 'shorten', 'translate', 'custom', 'ask', 'cite', 'fix', 'review'];
export const slotTask = (slot: AiSlot): AiTask => (slot === 'fix' || slot === 'review' ? slot : 'rewrite');

/**
 * Where an option's requests go: an API model (billed to the API key), or a coding agent run on
 * this computer in print mode (Claude Code, Antigravity …, under the agent's own sign-in).
 */
export type AiRoute = { via: 'api'; model: ModelId } | { via: 'agent'; agent: string; model?: string; effort?: string };

/** How deeply the model thinks for each task (output_config.effort / reasoning.effort). */
const TASK_EFFORT: Record<AiTask, 'medium' | 'high'> = { fix: 'medium', rewrite: 'medium', review: 'high' };

const isModelId = (id: unknown): id is ModelId => MODELS.some((m) => m.id === id);
export const modelInfo = (id: ModelId) => MODELS.find((m) => m.id === id)!;

/** API keys are kept outside the repository, in the user's config folder. */
// Read on every call so that tests (and the desktop app) can point it elsewhere
export const settingsFile = () => process.env.SYNTEX_SETTINGS ?? join(CONFIG_DIR, 'settings.json');

interface Settings {
  anthropicApiKey?: string;
  openaiApiKey?: string;
  geminiApiKey?: string;
  /** Model chosen per task; missing tasks use DEFAULT_MODEL */
  models?: Partial<Record<AiTask, string>>;
  /** API or agent per option; missing options use the API with their task's model */
  routes?: Partial<Record<AiSlot, AiRoute>>;
  /** Sent to MyMemory with free translations, which raises its daily limit (see dictionary.ts) */
  translationEmail?: string;
  /** Raises the daily limit of paper searches (see references.ts) */
  openAlexKey?: string;
}

const KEY_FIELD = {
  anthropic: 'anthropicApiKey',
  openai: 'openaiApiKey',
  gemini: 'geminiApiKey',
} as const satisfies Record<Provider, keyof Settings>;

/** Environment variables each provider's key can come from, in order. */
const KEY_ENV: Record<Provider, string[]> = {
  anthropic: ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'],
  openai: ['OPENAI_API_KEY'],
  gemini: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
};

async function readSettings(): Promise<Settings> {
  try {
    return JSON.parse(await readFile(settingsFile(), 'utf8')) as Settings;
  } catch {
    return {};
  }
}

let updating: Promise<unknown> = Promise.resolve();

/** Changes the settings, one change after another, so two at once don't undo each other. */
function updateSettings(change: (s: Settings) => void): Promise<void> {
  const done = updating.then(async () => {
    const s = await readSettings();
    change(s);
    await writeJson(settingsFile(), s);
  });
  updating = done.catch(() => {});
  return done;
}

export async function getTranslationEmail(): Promise<string | null> {
  return (await readSettings()).translationEmail ?? null;
}

/** An empty or null email removes it. */
export async function setTranslationEmail(email: string | null): Promise<string | null> {
  const value = email?.trim() || null;
  if (value && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) throw new HttpError(400, "That isn't an email address.");
  await updateSettings((s) => {
    if (value) s.translationEmail = value;
    else delete s.translationEmail;
  });
  return value;
}

/** The key for OpenAlex: saved in settings, else from the environment. */
export async function getOpenAlexKey(): Promise<{ key: string; source: 'settings' | 'env' } | null> {
  const saved = (await readSettings()).openAlexKey;
  if (saved) return { key: saved, source: 'settings' };
  const env = process.env.OPENALEX_API_KEY?.trim();
  return env ? { key: env, source: 'env' } : null;
}

/** null removes it. */
export async function saveOpenAlexKey(key: string | null) {
  await updateSettings((s) => {
    if (key) s.openAlexKey = key;
    else delete s.openAlexKey;
  });
}

export type CredentialSource = 'settings' | 'env' | 'profile' | null;

export async function credentialSource(provider: Provider = 'anthropic'): Promise<CredentialSource> {
  if ((await readSettings())[KEY_FIELD[provider]]) return 'settings';
  if (KEY_ENV[provider].some((v) => process.env[v])) return 'env';
  if (provider === 'anthropic' && existsSync(join(homedir(), '.config', 'anthropic'))) return 'profile';
  return null;
}

export async function credentialSources(): Promise<Record<Provider, CredentialSource>> {
  return Object.fromEntries(await Promise.all(PROVIDERS.map(async (p) => [p, await credentialSource(p)]))) as Record<
    Provider,
    CredentialSource
  >;
}

const KEY_FORMAT: Record<Provider, { re: RegExp; hint: string }> = {
  anthropic: { re: /^sk-ant-[A-Za-z0-9_-]{20,}$/, hint: 'an Anthropic API key (it should start with sk-ant-…)' },
  openai: { re: /^sk-(?!ant-)[A-Za-z0-9_-]{20,}$/, hint: 'an OpenAI API key (it should start with sk-…)' },
  // Google has several key formats (AIza…, and newer ones with other characters): only the
  // length and the absence of spaces are checked here; the key itself is checked with Google.
  gemini: { re: /^[\x21-\x7e]{20,}$/, hint: 'a Gemini API key (from Google AI Studio)' },
};

/** The key without spaces or line breaks picked up when copying; throws if it can't be the provider's key. */
export function normalizeApiKey(provider: Provider, key: string): string {
  const k = key.replace(/\s+/g, '');
  const f = KEY_FORMAT[provider];
  if (!f.re.test(k)) throw new HttpError(400, `This doesn't look like ${f.hint}.`);
  return k;
}

export async function setApiKey(provider: Provider, key: string | null) {
  if (!PROVIDERS.includes(provider)) throw new HttpError(400, `Unknown AI provider: ${provider}`);
  const value = key ? normalizeApiKey(provider, key) : null;
  await updateSettings((s) => {
    if (value) s[KEY_FIELD[provider]] = value;
    else delete s[KEY_FIELD[provider]];
  });
  if (provider === 'anthropic') {
    clientVersion++;
    cached = null;
  }
}

/** The key for OpenAI or Gemini: saved in settings, else from the environment. */
export async function getApiKey(provider: Exclude<Provider, 'anthropic'>): Promise<string> {
  const saved = (await readSettings())[KEY_FIELD[provider]];
  const key = saved ?? KEY_ENV[provider].map((v) => process.env[v]).find(Boolean);
  if (!key) throw notConnected(provider);
  return key;
}

function notConnected(provider: Provider) {
  const env = KEY_ENV[provider][0];
  return new HttpError(
    412,
    provider === 'anthropic'
      ? 'Claude API not connected. Enter an API key in the "AI" settings or run `ant auth login` in a terminal.'
      : `${PROVIDER_NAMES[provider]} not connected. Enter an API key in the "AI" settings or set the ${env} environment variable.`,
  );
}

/** The model selected for each task. */
export async function getModels(): Promise<Record<AiTask, ModelId>> {
  const chosen = (await readSettings()).models ?? {};
  return Object.fromEntries(
    AI_TASKS.map((t) => [t, isModelId(chosen[t]) ? chosen[t] : DEFAULT_MODEL]),
  ) as Record<AiTask, ModelId>;
}

export async function setModels(models: Partial<Record<AiTask, string>>) {
  for (const [task, id] of Object.entries(models)) {
    if (!AI_TASKS.includes(task as AiTask)) throw new HttpError(400, `Unknown AI task: ${task}`);
    if (!isModelId(id)) throw new HttpError(400, `Unknown model: ${id}`);
  }
  await updateSettings((s) => {
    s.models = { ...s.models, ...models };
  });
}

/**
 * The route of each option: its saved choice, or the API with its task's model. Questions follow
 * the choice for "your own instruction" until they get their own, so they work with it at once;
 * checking citations follows the one for questions.
 */
export async function getRoutes(): Promise<Record<AiSlot, AiRoute>> {
  const [saved, models] = [(await readSettings()).routes ?? {}, await getModels()];
  const like: Partial<Record<AiSlot, AiSlot>> = { cite: 'ask', ask: 'custom' };
  const chosen = (slot: AiSlot): AiRoute | null => validRoute(saved[slot]) ?? (like[slot] ? chosen(like[slot]) : null);
  return Object.fromEntries(AI_SLOTS.map((slot) => [slot, chosen(slot) ?? { via: 'api', model: models[slotTask(slot)] }])) as Record<AiSlot, AiRoute>;
}

/** The route if it names a known model, or a known agent with an acceptable model and effort; else null. */
export function validRoute(r: unknown): AiRoute | null {
  const o = r as Partial<{ via: string; model: unknown; agent: unknown; effort: unknown }> | null;
  if (o?.via === 'api') return isModelId(o.model) ? { via: 'api', model: o.model } : null;
  if (o?.via !== 'agent') return null;
  const choice = agentChoice(o.agent, o.model, o.effort);
  if (!choice || (o.model !== undefined && o.model !== '' && !choice.model)) return null;
  const levelled = !!(choice.agent.levelInName && choice.model && splitLevel(choice.model, choice.agent.efforts).level);
  if (o.effort !== undefined && o.effort !== '' && !choice.effort && !levelled && choice.agent.efforts.length > 0) return null;
  return { via: 'agent', agent: choice.agent.id, ...(choice.model && { model: choice.model }), ...(choice.effort && { effort: choice.effort }) };
}

export async function setRoute(slot: string, route: unknown) {
  if (!AI_SLOTS.includes(slot as AiSlot)) throw new HttpError(400, `Unknown AI option: ${slot}`);
  const valid = validRoute(route);
  if (!valid) throw new HttpError(400, 'Unknown model, agent or effort level');
  await updateSettings((s) => {
    s.routes = { ...s.routes, [slot]: valid };
  });
}

/**
 * Request parameters for a task: model, provider, effort and, where the model supports it,
 * the server-side fallback that reruns a refused request on a suitable model (Claude only).
 * `chosen`: the option's own model, instead of the task's.
 */
export async function requestParams(task: AiTask, chosen?: ModelId) {
  const model = chosen ?? (await getModels())[task];
  const info = modelInfo(model);
  // Fable 5.2 is tuned to start at high effort
  const effort = model === 'claude-fable-5-2' ? 'high' : TASK_EFFORT[task];
  return {
    model,
    provider: info.provider as Provider,
    name: info.name as string,
    effort,
    fallback: info.serverFallback ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {},
  };
}

let cached: Anthropic | null = null;
let clientVersion = 0;

export async function getClient(): Promise<Anthropic> {
  if (cached) return cached;
  const v = clientVersion;
  if (!(await credentialSource('anthropic'))) throw notConnected('anthropic');
  const { anthropicApiKey } = await readSettings();
  // Without a key in settings, the SDK uses the environment variable or the `ant auth login` profile.
  const client = anthropicApiKey ? new Anthropic({ apiKey: anthropicApiKey }) : new Anthropic();
  if (clientVersion === v) cached = client;
  return client;
}

/** Turns SDK errors into messages to show the user. */
export function aiError(err: unknown): HttpError {
  if (err instanceof HttpError) return err;
  if (err instanceof Anthropic.AuthenticationError) return new HttpError(401, 'Invalid API key, or it has expired.');
  if (err instanceof Anthropic.PermissionDeniedError) return new HttpError(403, 'This API key doesn\'t have access to the model.');
  if (err instanceof Anthropic.RateLimitError) return new HttpError(429, 'API rate limit reached; try again shortly.');
  if (err instanceof Anthropic.BadRequestError) return new HttpError(400, `The Claude API rejected the request: ${err.message}`);
  // A kind of APIError, so before it
  if (err instanceof Anthropic.APIConnectionError) return new HttpError(502, 'Couldn\'t connect to the Claude API; check your internet connection.');
  if (err instanceof Anthropic.APIError) return new HttpError(502, `Claude API error (${err.status ?? 'connection'}): ${err.message}`);
  return new HttpError(500, (err as Error).message);
}

/** Checks why the response ended; refused or truncated responses become errors. */
export function checkStop(msg: { stop_reason: string | null }) {
  if (msg.stop_reason === 'refusal') throw new HttpError(422, 'Claude declined this request (safety refusal).');
  if (msg.stop_reason === 'max_tokens') throw new HttpError(422, 'The response hit the length limit; try with shorter text.');
}
