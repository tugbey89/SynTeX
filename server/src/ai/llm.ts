/**
 * One interface over the three AI providers: Claude (Anthropic SDK), OpenAI (Responses API)
 * and Gemini (generateContent). OpenAI and Gemini are called over plain HTTP, so they need no
 * extra dependencies.
 */
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z } from 'zod';
import { HttpError } from '../paths.ts';
import { agentMessage, agentName, jsonFromText, runAgent } from './agentRun.ts';
import { PROVIDER_NAMES, checkStop, getApiKey, getClient, getModels, getRoutes, requestParams, type AiRoute, type AiSlot, type AiTask, type Provider } from './client.ts';

const MAX_TOKENS = 64000;

export interface Prompt {
  system: string;
  user: string;
}

/** Overridable in tests. */
export const endpoints = {
  openai: 'https://api.openai.com/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta',
};

/**
 * Asks the provider whether it accepts the key (listing models costs nothing). A refused key
 * throws with the provider's message; when the provider can't be reached, the key isn't checked.
 */
export async function checkApiKey(provider: Exclude<Provider, 'anthropic'>, key: string): Promise<void> {
  const url = provider === 'gemini' ? `${endpoints.gemini}/models?pageSize=1` : `${endpoints.openai}/models`;
  const headers: Record<string, string> = provider === 'gemini' ? { 'x-goog-api-key': key } : { Authorization: `Bearer ${key}` };
  let res: Response;
  try {
    res = await fetch(url, { headers, signal: AbortSignal.timeout(10_000) });
  } catch {
    return;
  }
  if (res.ok || res.status === 429 || res.status >= 500) {
    await res.body?.cancel().catch(() => {});
    return; // busy or down: not the key's fault
  }
  let detail = '';
  try {
    const body = (await res.json()) as { error?: { message?: string } };
    detail = (body.error?.message ?? '').trim().replace(/\.$/, '');
  } catch {
    /* no JSON body */
  }
  throw new HttpError(400, `${PROVIDER_NAMES[provider]} didn't accept this key${detail ? `: ${detail}` : ` (HTTP ${res.status})`}.`);
}

/**
 * Where a request goes: the option's route; without an option, fix and review are their own
 * options, and anything else uses its task's API model.
 */
async function routeFor(task: AiTask, slot?: AiSlot): Promise<AiRoute> {
  const s = slot ?? (task === 'fix' || task === 'review' ? task : null);
  return s ? (await getRoutes())[s] : { via: 'api', model: (await getModels())[task] };
}

/** Asks the option's model (or agent) for a JSON answer matching the schema. */
export async function generateJson<S extends z.ZodType>(task: AiTask, prompt: Prompt, schema: S, slot?: AiSlot, signal?: AbortSignal): Promise<z.infer<S>> {
  const route = await routeFor(task, slot);
  if (route.via === 'agent') {
    const answer = `one JSON object (no code fence) that matches this JSON Schema:\n${JSON.stringify(jsonSchema(schema, 'openai'))}\n`;
    let text = '';
    for await (const d of runAgent(route, agentMessage(prompt, answer), signal)) text += d;
    let data: unknown;
    try {
      data = jsonFromText(text);
    } catch {
      throw new HttpError(502, `${agentName(route)} didn't answer with JSON. Try again, or choose another model for this in AI settings.`);
    }
    const parsed = schema.safeParse(data);
    if (!parsed.success) throw new HttpError(502, `${agentName(route)} answered in the wrong shape. Try again, or choose another model.`);
    return parsed.data;
  }
  const params = await requestParams(task, route.model);
  if (params.provider === 'anthropic') {
    const client = await getClient();
    const stream = client.beta.messages.stream(
      {
        model: params.model,
        max_tokens: MAX_TOKENS,
        ...params.fallback,
        output_config: { effort: params.effort, format: betaZodOutputFormat(schema) },
        system: prompt.system,
        messages: [{ role: 'user', content: prompt.user }],
      },
      signal ? { signal } : undefined,
    );
    const msg = await stream.finalMessage();
    checkStop(msg);
    if (!msg.parsed_output) throw new HttpError(502, `${params.name} didn't return a valid answer.`);
    return msg.parsed_output as z.infer<S>;
  }

  let text = '';
  for await (const d of streamFromHttp(params.provider, params.model, params.effort, prompt, jsonSchema(schema, params.provider), signal)) text += d;
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new HttpError(502, `${params.name} didn't return valid JSON.`);
  }
  const parsed = schema.safeParse(data);
  if (!parsed.success) throw new HttpError(502, `${params.name} returned an answer in the wrong shape.`);
  return parsed.data;
}

/**
 * Streams the option's model's (or agent's) plain-text answer as deltas.
 * `answer`: what an agent is told to reply with.
 */
export async function* streamText(task: AiTask, prompt: Prompt, slot?: AiSlot, answer = 'the revised passage', signal?: AbortSignal): AsyncGenerator<string> {
  const route = await routeFor(task, slot);
  if (route.via === 'agent') {
    yield* runAgent(route, agentMessage(prompt, answer), signal);
    return;
  }
  const params = await requestParams(task, route.model);
  if (params.provider !== 'anthropic') {
    yield* streamFromHttp(params.provider, params.model, params.effort, prompt, undefined, signal);
    return;
  }
  const client = await getClient();
  const stream = client.beta.messages.stream(
    {
      model: params.model,
      max_tokens: MAX_TOKENS,
      ...params.fallback,
      output_config: { effort: params.effort },
      system: prompt.system,
      messages: [{ role: 'user', content: prompt.user }],
    },
    signal ? { signal } : undefined,
  );
  for await (const ev of stream) {
    if (ev.type === 'content_block_delta' && ev.delta.type === 'text_delta') yield ev.delta.text;
  }
  checkStop(await stream.finalMessage());
}

// --- JSON schema for OpenAI / Gemini ----------------------------------------------------

const SAFE_BOUNDS = new Set([Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER]);

/**
 * Converts a zod schema to JSON Schema. Drops `$schema` and zod's ±2^53 integer bounds; Gemini
 * also gets no `additionalProperties`, which OpenAI's strict mode on the other hand requires.
 */
export function jsonSchema(schema: z.ZodType, provider: Exclude<Provider, 'anthropic'>): Record<string, unknown> {
  const clean = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(clean);
    if (!v || typeof v !== 'object') return v;
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) {
      if (k === '$schema') continue;
      if ((k === 'minimum' || k === 'maximum') && SAFE_BOUNDS.has(x as number)) continue;
      if (k === 'additionalProperties' && provider === 'gemini') continue;
      out[k] = clean(x);
    }
    return out;
  };
  return clean(z.toJSONSchema(schema)) as Record<string, unknown>;
}

// --- HTTP providers ------------------------------------------------------------------------

const HTTP_STREAM_TIMEOUT_MS = 10 * 60_000;

async function* streamFromHttp(
  provider: Exclude<Provider, 'anthropic'>,
  model: string,
  effort: 'medium' | 'high',
  prompt: Prompt,
  schema?: Record<string, unknown>,
  signal?: AbortSignal,
): AsyncGenerator<string> {
  const key = await getApiKey(provider);
  const name = PROVIDER_NAMES[provider];
  let url: string;
  let headers: Record<string, string>;
  let body: unknown;
  if (provider === 'openai') {
    url = `${endpoints.openai}/responses`;
    headers = { authorization: `Bearer ${key}` };
    body = {
      model,
      instructions: prompt.system,
      input: prompt.user,
      max_output_tokens: MAX_TOKENS,
      reasoning: { effort },
      stream: true,
      store: false,
      ...(schema && { text: { format: { type: 'json_schema', name: 'answer', schema, strict: true } } }),
    };
  } else {
    url = `${endpoints.gemini}/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;
    headers = { 'x-goog-api-key': key };
    body = {
      systemInstruction: { parts: [{ text: prompt.system }] },
      contents: [{ role: 'user', parts: [{ text: prompt.user }] }],
      generationConfig: {
        maxOutputTokens: MAX_TOKENS,
        ...(schema && { responseMimeType: 'application/json', responseJsonSchema: schema }),
      },
    };
  }

  const timeout = AbortSignal.timeout(HTTP_STREAM_TIMEOUT_MS);
  const fetchSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let res: Response;
  try {
    res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: fetchSignal });
  } catch (e) {
    if (signal?.aborted) return;
    throw new HttpError(502, `Couldn't connect to the ${name}; check your internet connection.`);
  }
  if (!res.ok || !res.body) throw await httpError(provider, res);

  const state = { completed: false, emitted: false };
  try {
    for await (const data of sseData(res.body)) {
      if (signal?.aborted) return;
      let ev: Record<string, any>;
      try {
        ev = JSON.parse(data);
      } catch {
        continue;
      }
      const chunks = provider === 'openai' ? openaiEvent(ev, state) : geminiEvent(ev, state);
      for (const chunk of chunks) {
        state.emitted = true;
        yield chunk;
      }
    }
  } catch (e) {
    if (signal?.aborted) return;
    if (e instanceof HttpError) throw e;
    throw new HttpError(502, `The connection to the ${name} was lost before the answer was complete; try again.`);
  }
  if (!signal?.aborted && (!state.completed || !state.emitted)) {
    throw new HttpError(502, `The ${name} closed the stream before completing its answer; try again.`);
  }
}

function* openaiEvent(ev: Record<string, any>, state: { completed: boolean }): Generator<string> {
  switch (ev.type) {
    case 'response.output_text.delta':
      if (typeof ev.delta === 'string') yield ev.delta;
      return;
    case 'response.completed':
      state.completed = true;
      return;
    case 'response.refusal.delta':
    case 'response.refusal.done':
      throw new HttpError(422, 'OpenAI declined this request (safety refusal).');
    case 'response.incomplete': {
      const reason = ev.response?.incomplete_details?.reason;
      if (reason === 'content_filter') throw new HttpError(422, 'OpenAI declined this request (content filter).');
      throw new HttpError(422, 'The response hit the length limit; try with shorter text.');
    }
    case 'response.failed':
      throw new HttpError(502, `OpenAI API error: ${ev.response?.error?.message ?? 'the request failed'}`);
    case 'error':
      throw new HttpError(502, `OpenAI API error: ${ev.message ?? ev.error?.message ?? 'unknown error'}`);
  }
}

function* geminiEvent(ev: Record<string, any>, state: { completed: boolean }): Generator<string> {
  if (ev.promptFeedback?.blockReason) throw new HttpError(422, `Gemini declined this request (${ev.promptFeedback.blockReason}).`);
  const cand = ev.candidates?.[0];
  if (!cand) return;
  for (const part of cand.content?.parts ?? []) {
    // Parts marked `thought` are thinking summaries, not the answer
    if (typeof part.text === 'string' && !part.thought) yield part.text;
  }
  const reason = cand.finishReason;
  if (reason === 'STOP') state.completed = true;
  if (reason === 'MAX_TOKENS') throw new HttpError(422, 'The response hit the length limit; try with shorter text.');
  if (reason && !['STOP', 'FINISH_REASON_UNSPECIFIED'].includes(reason)) {
    throw new HttpError(422, `Gemini stopped without an answer (${reason}).`);
  }
}

/** Data lines of a server-sent event stream. Ending it early (an error, the window closed) ends the request too. */
export async function* sseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let buf = '';
  let data: string[] = [];
  const reader = body.getReader();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      buf += done ? decoder.decode() : decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).replace(/\r$/, '');
        buf = buf.slice(nl + 1);
        if (line === '') {
          if (data.length) yield data.join('\n');
          data = [];
        } else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
      }
      if (done) break;
    }
    if (buf.startsWith('data:')) data.push(buf.slice(5).replace(/^ /, ''));
    if (data.length) yield data.join('\n');
  } finally {
    await reader.cancel().catch(() => {});
  }
}

async function httpError(provider: Exclude<Provider, 'anthropic'>, res: Response): Promise<HttpError> {
  const name = PROVIDER_NAMES[provider];
  let detail = '';
  try {
    const j = (await res.json()) as { error?: { message?: string } } | { error?: { message?: string } }[];
    detail = (Array.isArray(j) ? j[0]?.error?.message : j.error?.message) ?? '';
  } catch {
    /* no JSON body */
  }
  const s = res.status;
  // Gemini answers an invalid key with 400 API_KEY_INVALID
  if (s === 401 || /api key not valid|API_KEY_INVALID|incorrect api key/i.test(detail)) {
    return new HttpError(401, `Invalid API key for the ${name}, or it has expired.`);
  }
  if (s === 403) return new HttpError(403, `This ${name} key doesn't have access to the model.${detail ? ` ${detail}` : ''}`);
  if (s === 404) return new HttpError(404, `The ${name} doesn't know this model; choose another in the AI settings.${detail ? ` ${detail}` : ''}`);
  if (s === 429) return new HttpError(429, `${name} rate limit or quota reached; try again shortly.${detail ? ` ${detail}` : ''}`);
  if (s === 400) return new HttpError(400, `The ${name} rejected the request: ${detail || res.statusText}`);
  return new HttpError(502, `${name} error (${s}): ${detail || res.statusText}`);
}
