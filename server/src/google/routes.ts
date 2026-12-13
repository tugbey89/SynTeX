// HTTP endpoints for the Google connection.
import type { FastifyInstance } from 'fastify';
import { HttpError } from '../paths.ts';
import { isSameOrigin } from '../terminal.ts';
import { account, accessToken, disconnect, finishSignIn, startSignIn } from './auth.ts';
import { driveScope, googleConfig } from './config.ts';

const page = (title: string, text: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${title}</title>
<style>body{font:15px system-ui,sans-serif;display:grid;place-items:center;height:90vh;color:#1f2328}main{max-width:460px;text-align:center}</style>
</head><body><main><h2>${title}</h2><p>${text}</p></main></body></html>`;

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function registerGoogle(app: FastifyInstance) {
  // Requests that change something must come from SynTeX's own page: a browser sends the Origin
  // of the page making a cross-site request, so another website can't connect or disconnect.
  app.addHook('onRequest', async (req, reply) => {
    if (req.method === 'GET' || req.method === 'HEAD') return;
    if (!req.url.startsWith('/api/google/')) return;
    if (req.headers.origin && !isSameOrigin(req.headers.origin, req.headers.host)) {
      return reply.code(403).send({ error: 'Only SynTeX itself can do this' });
    }
  });

  app.get('/api/google/status', async () => {
    const cfg = googleConfig();
    const a = await account();
    return {
      configured: !!cfg,
      pickerReady: !!cfg?.apiKey,
      fullDrive: driveScope().endsWith('/drive'),
      connected: !!a,
      email: a?.email ?? null,
      name: a?.name ?? null,
    };
  });

  app.post('/api/google/connect', async (req) => {
    // Google sends the browser back to the address SynTeX was opened at (checked by the Host hook).
    return { url: startSignIn(`http://${req.headers.host}`) };
  });

  app.get<{ Querystring: { code?: string; state?: string; error?: string } }>('/api/google/callback', async (req, reply) => {
    reply.type('text/html; charset=utf-8');
    if (req.query.error) {
      return page('Google connection cancelled', `Google said: ${escapeHtml(req.query.error)}. You can close this tab and try again from SynTeX.`);
    }
    try {
      const a = await finishSignIn(req.query.code ?? '', req.query.state ?? '');
      return page('Connected to Google', `SynTeX is now connected as ${escapeHtml(a.email || a.name)}. You can close this tab and go back to SynTeX.`);
    } catch (e) {
      reply.code(e instanceof HttpError ? e.status : 500);
      return page('Couldn\'t connect to Google', `${escapeHtml((e as Error).message)}<br>Close this tab and try again from SynTeX.`);
    }
  });

  app.post('/api/google/disconnect', async () => {
    await disconnect();
    return { ok: true };
  });

  /** What the Google Picker needs: a short-lived access token, never the refresh token. */
  app.get('/api/google/picker', async () => {
    const cfg = googleConfig();
    if (!cfg) throw new HttpError(400, 'Google isn\'t set up');
    if (!cfg.apiKey) throw new HttpError(400, 'The Google Picker needs an API key: set SYNTEX_GOOGLE_API_KEY (see the README).');
    return { token: await accessToken(), apiKey: cfg.apiKey, appId: cfg.appId };
  });
}
