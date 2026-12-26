// Paperpal's checks (similarity, references, journal requirements) on the compiled PDF, through the
// connector Paperpal offers to other programs (an MCP server) and the user's own Paperpal account.
// Sign-in opens in the browser (OAuth with PKCE, back to SynTeX's own port). The tokens stay in
// CONFIG_DIR/paperpal.json (mode 0600) and are never sent to the interface. A PDF is only sent when
// the user presses the button; the last result is kept in the project's .syntex/paperpal.json.
import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { whenCompiled } from './compiler.ts';
import { writeJson } from './jsonFile.ts';
import { CONFIG_DIR, HttpError, buildOutput, projectDir } from './paths.ts';

/** Tests put a stand-in for both servers here. */
const testBase = () => process.env.SYNTEX_PAPERPAL_TEST_BASE;
const mcpUrl = () => (testBase() ? `${testBase()}/mcp` : 'https://edit-connector.paperpal.com/mcp');
const authUrl = () => (testBase() ? `${testBase()}/auth` : 'https://sso.editage.com/mcp');
const accountFile = () => process.env.SYNTEX_PAPERPAL_FILE ?? join(CONFIG_DIR, 'paperpal.json');

const SCOPE = 'profile email';
const PROTOCOL = '2025-06-18';
const TIMEOUT_MS = 60_000;
const UPLOAD_TIMEOUT_MS = 180_000;
/** The connector's own limit */
const MAX_PDF = 26_214_400;
const SIGN_IN_MS = 30 * 60_000;

/** The connector's fourth check, grammar, only takes Word files. */
export const CHECKS = ['plagiarism', 'references', 'journal'] as const;
export type CheckKey = (typeof CHECKS)[number];

/** Words left for a check as Paperpal last reported them */
export interface Quota {
  remaining: number;
  total: number;
  /** The day the words are renewed, as Paperpal writes it (01-Jan-2027) */
  renewed: string | null;
}

interface Account {
  clientId: string;
  refreshToken: string;
  accessToken?: string;
  /** ms since epoch */
  expiresAt?: number;
  quota?: Partial<Record<CheckKey, Quota>>;
}

export interface PaperpalCheck {
  key: string;
  label: string;
  status: 'queued' | 'running' | 'complete' | 'failed' | 'unavailable';
  summary: string;
  findings: string[];
  /** The full report on Paperpal's site */
  report: string | null;
}

export interface PaperpalRun {
  id: string;
  main: string;
  /** When the PDF was sent (ms) */
  at: number;
  running: boolean;
  checks: PaperpalCheck[];
  /** Checks Paperpal didn't run, with its reason */
  blocked: { key: string; reason: string }[];
  /** Why the latest state couldn't be read, if it couldn't */
  problem?: string;
}

class NotConnected extends HttpError {
  constructor(message = 'Not connected to Paperpal') {
    super(401, message);
  }
}

// --- Account ------------------------------------------------------------------

let cache: Account | null | undefined;

async function load(): Promise<Account | null> {
  if (cache !== undefined) return cache;
  let found: Account | null = null;
  try {
    const a = JSON.parse(await readFile(accountFile(), 'utf8')) as Account;
    if (a.refreshToken && a.clientId) found = a;
  } catch {
    /* not connected */
  }
  // Signed in or out while the file was read: that is newer
  if (cache === undefined) cache = found;
  return cache;
}

let writing: Promise<unknown> = Promise.resolve();

/** One write after another, so the last one is what stays in the file. */
function save(a: Account | null): Promise<void> {
  cache = a;
  const file = accountFile();
  const done = writing.then(() => (a ? writeJson(file, a) : rm(file, { force: true })));
  writing = done.catch(() => {});
  return done;
}

async function request(url: string, init: RequestInit, timeout = TIMEOUT_MS): Promise<{ res: Response; text: string }> {
  try {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeout) });
    return { res, text: await res.text() };
  } catch (e) {
    const err = e as Error;
    throw new HttpError(502, `Can't reach Paperpal: ${err.name === 'TimeoutError' || err.name === 'AbortError' ? "it didn't answer in time" : err.message}`);
  }
}

function parse(text: string): Record<string, unknown> {
  try {
    const v = JSON.parse(text) as unknown;
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Sign-ins started but not finished, by their state */
const pending = new Map<string, { clientId: string; verifier: string; redirect: string; at: number }>();
const base64url = (b: Buffer) => b.toString('base64url');

/** Paperpal's sign-in address; `origin` is the address SynTeX is reached at. */
export async function startSignIn(origin: string): Promise<string> {
  for (const [k, v] of pending) if (Date.now() - v.at > SIGN_IN_MS) pending.delete(k);
  if (pending.size >= 20) pending.delete(pending.keys().next().value!);
  const redirect = `${origin}/api/paperpal/callback`;
  // Paperpal has programs register themselves, with the address to come back to (the port can differ each time).
  const { res, text } = await request(`${authUrl()}/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      client_name: 'SynTeX',
      redirect_uris: [redirect],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      scope: SCOPE,
    }),
  });
  const clientId = str(parse(text).client_id);
  if (!res.ok || !clientId) throw new HttpError(502, `Paperpal didn't let SynTeX start a sign-in (HTTP ${res.status}); try again later.`);
  const state = base64url(randomBytes(24));
  const verifier = base64url(randomBytes(48));
  pending.set(state, { clientId, verifier, redirect, at: Date.now() });
  return `${authUrl()}/authorize?${new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirect,
    scope: SCOPE,
    state,
    code_challenge: base64url(createHash('sha256').update(verifier).digest()),
    code_challenge_method: 'S256',
    resource: mcpUrl(),
  })}`;
}

interface Tokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
}

async function tokenRequest(params: Record<string, string>): Promise<Tokens> {
  const { res, text } = await request(`${authUrl()}/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({ ...params, resource: mcpUrl() }),
  });
  const t = parse(text);
  const accessToken = str(t.access_token);
  if (!res.ok || !accessToken) {
    const why = str(t.error_description) || str(t.error) || `HTTP ${res.status}`;
    throw Object.assign(new HttpError(502, `Paperpal sign-in: ${why}`), { oauthError: str(t.error) });
  }
  const seconds = Number(t.expires_in) > 0 ? Number(t.expires_in) : 3600;
  return { accessToken, refreshToken: str(t.refresh_token), expiresAt: Date.now() + (seconds - 60) * 1000 };
}

/** Finishes the sign-in with the code Paperpal sent to the callback. */
export async function finishSignIn(code: string, state: string): Promise<void> {
  const p = pending.get(state);
  pending.delete(state);
  if (!p || Date.now() - p.at > SIGN_IN_MS) throw new HttpError(400, 'This sign-in link has expired or was already used. Start again from SynTeX.');
  const t = await tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: p.redirect, client_id: p.clientId, code_verifier: p.verifier });
  if (!t.refreshToken) throw new HttpError(502, "Paperpal didn't give SynTeX a lasting sign-in; try again.");
  await save({ clientId: p.clientId, ...t });
}

/** Forgets the sign-in on this computer. */
export const disconnect = () => save(null);

let refreshing: Promise<string> | null = null;

/** A valid access token; `rejected` is one Paperpal has just refused. */
async function accessToken(rejected?: string): Promise<string> {
  const a = await load();
  if (!a) throw new NotConnected();
  if (a.accessToken && a.accessToken !== rejected && (a.expiresAt ?? 0) > Date.now()) return a.accessToken;
  refreshing ??= (async () => {
    try {
      const t = await tokenRequest({ grant_type: 'refresh_token', refresh_token: a.refreshToken, client_id: a.clientId });
      // Signed out, or in again, meanwhile: this token isn't wanted any more
      if (cache?.refreshToken !== a.refreshToken) {
        if (!cache?.accessToken) throw new NotConnected();
        return cache.accessToken;
      }
      await save({ ...cache, ...t, refreshToken: t.refreshToken || a.refreshToken });
      return t.accessToken;
    } catch (e) {
      if (['invalid_grant', 'invalid_client', 'unauthorized_client'].includes((e as { oauthError?: string }).oauthError ?? '')) {
        if (cache?.refreshToken === a.refreshToken) await save(null);
        throw new NotConnected('The Paperpal sign-in has expired; connect again.');
      }
      throw e;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

// --- The connector --------------------------------------------------------------

/** The answer to request `id`: plain JSON, or one of the events of a stream. */
function answer(text: string, id: number): Record<string, unknown> | null {
  const parts = /^\s*\{/.test(text)
    ? [text]
    : text.split(/\r?\n\r?\n/).map((event) =>
        event
          .split(/\r?\n/)
          .filter((l) => l.startsWith('data:'))
          .map((l) => l.slice(5).trim())
          .join('\n'),
      );
  return parts.map(parse).find((m) => m.id === id) ?? null;
}

type Call = (name: string, args: Record<string, unknown>, timeout?: number) => Promise<Record<string, unknown>>;

/** Opens a session with the connector; the function returned calls its tools. */
async function connect(): Promise<Call> {
  let session: string | null = null;
  let version: string | null = null;
  let last = 0;
  const send = async (method: string, params: unknown, timeout?: number, notify = false): Promise<Record<string, unknown>> => {
    const id = ++last;
    const post = (token: string) =>
      request(
        mcpUrl(),
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
            Authorization: `Bearer ${token}`,
            ...(session ? { 'Mcp-Session-Id': session } : {}),
            ...(version ? { 'Mcp-Protocol-Version': version } : {}),
          },
          body: JSON.stringify({ jsonrpc: '2.0', ...(notify ? {} : { id }), method, params }),
        },
        timeout,
      );
    const token = await accessToken();
    let { res, text } = await post(token);
    if (res.status === 401) ({ res, text } = await post(await accessToken(token)));
    if (res.status === 401) throw new NotConnected('Paperpal no longer accepts the sign-in; disconnect and connect again.');
    if (!res.ok) throw new HttpError(502, `Paperpal answered with an error (HTTP ${res.status}); try again later.`);
    session = res.headers.get('mcp-session-id') ?? session;
    if (notify) return {};
    const m = answer(text, id);
    if (!m) throw new HttpError(502, 'Paperpal answered with something unexpected; try again later.');
    if (m.error) throw new HttpError(502, `Paperpal: ${str((m.error as { message?: unknown }).message) || 'the request failed'}`);
    return (m.result ?? {}) as Record<string, unknown>;
  };
  const hello = await send('initialize', { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: 'SynTeX', version: '1' } });
  version = str(hello.protocolVersion) || PROTOCOL;
  await send('notifications/initialized', undefined, undefined, true);
  return async (name, args, timeout) => {
    const r = await send('tools/call', { name, arguments: args }, timeout);
    const data = r.structuredContent;
    if (r.isError || !data || typeof data !== 'object') {
      const said = (Array.isArray(r.content) ? r.content : []).map((c) => str((c as { text?: unknown }).text)).join(' ').trim();
      throw new HttpError(502, `Paperpal: ${said.slice(0, 500) || "it didn't return a result"}`);
    }
    return data as Record<string, unknown>;
  };
}

// --- Results --------------------------------------------------------------------

const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);
const STATUSES = ['queued', 'running', 'complete', 'failed', 'unavailable'];

/** A link to show; only ones to Paperpal's own site. */
function link(v: unknown): string | null {
  try {
    const u = new URL(str(v));
    return u.protocol === 'https:' && /(^|\.)paperpal\.com$/.test(u.hostname) ? u.href : null;
  } catch {
    return null;
  }
}

function readCheck(c: Record<string, unknown>): PaperpalCheck {
  const d = (c.details ?? {}) as Record<string, unknown>;
  const summary = str(c.summary).trim();
  const status = STATUSES.includes(str(c.status)) ? (str(c.status) as PaperpalCheck['status']) : 'failed';
  const findings = (Array.isArray(c.findings) ? c.findings : []).map((f) => str(f).trim());
  return {
    key: str(c.key),
    label: str(c.label) || str(c.key),
    status,
    summary: summary || (status === 'failed' ? str(c.availability) : ''),
    // A check with one finding repeats it as the summary
    findings: findings.filter((f) => f && f !== summary),
    report: status === 'complete' ? (link(d.report_url) ?? link(d.editor_url)) : null,
  };
}

function readRun(d: Record<string, unknown>, main: string, at: number): PaperpalRun {
  const seen = (d.observation ?? {}) as Record<string, unknown>;
  // An error Paperpal won't recover from: waiting on would never end
  const stopped = seen.status === 'unavailable' && seen.retryable === false;
  return {
    id: str(d.check_run_id),
    main,
    at,
    running: d.state === 'running' && !stopped,
    checks: list(d.checks).map(readCheck),
    blocked: list(d.blocked_checks).map((b) => ({ key: str(b.key), reason: str(b.reason) })),
    ...(seen.status === 'unavailable' ? { problem: str(seen.message) || "Paperpal couldn't say how the checks are going." } : {}),
  };
}

/** Remembers the words left, which Paperpal only tells along with a check. */
async function noteQuota(d: Record<string, unknown>) {
  const a = await load();
  if (!a) return;
  const quota = { ...a.quota };
  for (const c of list(d.checks)) {
    const b = (c.details as { balance?: Record<string, unknown> } | undefined)?.balance;
    const key = CHECKS.find((k) => k === c.key);
    if (!key || !b || b.unlimited === true || typeof b.remaining !== 'number' || typeof b.total !== 'number') continue;
    quota[key] = { remaining: b.remaining, total: b.total, renewed: str(b.reload_date) || null };
  }
  if (JSON.stringify(quota) !== JSON.stringify(a.quota ?? {}) && cache === a) await save({ ...a, quota });
}

/** Quotas still valid: after the renewal day the count is no longer known. */
export function currentQuota(quota: Account['quota'], now = Date.now()): Partial<Record<CheckKey, Quota>> {
  return Object.fromEntries(Object.entries(quota ?? {}).filter(([, q]) => !(q.renewed && Date.parse(q.renewed) <= now)));
}

const runsFile = (dir: string) => join(dir, '.syntex', 'paperpal.json');

/** The last run of each document, by its main file */
async function readRuns(dir: string): Promise<Record<string, PaperpalRun>> {
  try {
    return parse(await readFile(runsFile(dir), 'utf8')) as Record<string, PaperpalRun>;
  } catch {
    return {};
  }
}

const keep = async (dir: string, run: PaperpalRun) => writeJson(runsFile(dir), { ...(await readRuns(dir)), [run.main]: run }, 0o644);

const sending = new Set<string>();

/** Sends the compiled PDF and starts the checks. Each call uses up words of the user's quota. */
export async function startChecks(dir: string, main: string, name: string, wanted: unknown): Promise<PaperpalRun> {
  const checks = CHECKS.filter((c) => Array.isArray(wanted) && wanted.includes(c));
  if (!checks.length) throw new HttpError(400, 'Choose at least one check');
  if (sending.has(dir)) throw new HttpError(409, 'The paper is already being sent to Paperpal');
  sending.add(dir);
  try {
    await whenCompiled(dir);
    const file = buildOutput(dir, main, '.pdf');
    if (!existsSync(file)) throw new HttpError(404, 'No PDF yet; compile first');
    const pdf = await readFile(file);
    if (pdf.length > MAX_PDF) throw new HttpError(400, `The PDF is ${Math.ceil(pdf.length / 1_048_576)} MB; Paperpal takes files up to 25 MB.`);
    const call = await connect();
    const up = await call(
      'upload_document',
      { filename: name, content_type: 'application/pdf', size_bytes: pdf.length, data_base64: pdf.toString('base64') },
      UPLOAD_TIMEOUT_MS,
    );
    const d = await call(
      'start_document_checks',
      { paperpal_file_id: up.paperpal_file_id, filename: up.filename, content_type: up.content_type, size_bytes: up.size_bytes, checks },
      UPLOAD_TIMEOUT_MS,
    );
    const run = readRun(d, main, Date.now());
    if (!run.id) throw new HttpError(502, "Paperpal took the PDF but didn't start the checks; look at the document on paperpal.com.");
    await keep(dir, run);
    await noteQuota(d);
    return run;
  } finally {
    sending.delete(dir);
  }
}

/** The document's last run, with its latest state when it was still going. */
export async function lastRun(dir: string, main: string): Promise<PaperpalRun | null> {
  const run = (await readRuns(dir))[main];
  if (!run?.id) return null;
  if (!run.running || !(await load())) return run;
  const d = await (await connect())('get_check_run_status', { check_run_id: run.id });
  const next = readRun(d, main, run.at);
  // Another PDF may have been sent meanwhile
  if ((await readRuns(dir))[main]?.id === run.id) await keep(dir, { ...next, id: run.id });
  await noteQuota(d);
  return { ...next, id: run.id };
}

// --- Routes ---------------------------------------------------------------------

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const page = (title: string, text: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${title}</title>
<style>body{font:15px system-ui,sans-serif;display:grid;place-items:center;height:90vh;color:#1f2328}main{max-width:460px;text-align:center}</style>
</head><body><main><h2>${title}</h2><p>${text}</p></main></body></html>`;

type P = { Params: { project: string } };

export function registerPaperpal(app: FastifyInstance, requireTexMain: (dir: string, main: unknown) => { rel: string }) {
  app.get('/api/paperpal/status', async () => {
    const a = await load();
    return { connected: !!a, quota: currentQuota(a?.quota) };
  });

  // Paperpal sends the browser back to the address SynTeX was opened at (checked by the Host hook).
  app.post('/api/paperpal/connect', async (req) => ({ url: await startSignIn(`http://${req.headers.host}`) }));

  app.get<{ Querystring: { code?: string; state?: string; error?: string } }>('/api/paperpal/callback', async (req, reply) => {
    reply.type('text/html; charset=utf-8');
    if (req.query.error) return page('Paperpal sign-in cancelled', `Paperpal said: ${escapeHtml(String(req.query.error))}. You can close this tab and try again from SynTeX.`);
    try {
      await finishSignIn(String(req.query.code ?? ''), String(req.query.state ?? ''));
      return page('Connected to Paperpal', 'You can close this tab and go back to SynTeX.');
    } catch (e) {
      reply.code(e instanceof HttpError ? e.status : 500);
      return page("Couldn't connect to Paperpal", `${escapeHtml((e as Error).message)}<br>Close this tab and try again from SynTeX.`);
    }
  });

  app.post('/api/paperpal/disconnect', async () => {
    await disconnect();
    return { ok: true };
  });

  app.get<P & { Querystring: { main?: string } }>('/api/projects/:project/paperpal', async (req) => {
    const dir = projectDir(req.params.project);
    return { run: await lastRun(dir, requireTexMain(dir, req.query.main).rel) };
  });

  app.post<P & { Body: { main?: string; checks?: unknown } }>('/api/projects/:project/paperpal', async (req) => {
    const dir = projectDir(req.params.project);
    const { rel } = requireTexMain(dir, req.body?.main);
    const pdf = basename(rel).replace(/\.tex$/i, '.pdf');
    // "main.pdf" says little in a list of documents; name it after the project instead.
    return startChecks(dir, rel, pdf.toLowerCase() === 'main.pdf' ? `${req.params.project}.pdf` : pdf, req.body?.checks);
  });
}

/** For tests: read the account from its file again. */
export function resetPaperpal() {
  cache = undefined;
}
