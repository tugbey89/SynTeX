// HTTP endpoints for the Google connection and Drive sync.
import type { FastifyInstance } from 'fastify';
import { HttpError, projectDir } from '../paths.ts';
import { isSameOrigin } from '../terminal.ts';
import { account, accessToken, disconnect, finishSignIn, startSignIn } from './auth.ts';
import { driveScope, googleConfig, saveClientConfig } from './config.ts';
import { cancelPick, finishPick, pickRequest, pickResult, startPick, type PickRequest } from './pick.ts';
import { backupStatus, driveProjects, runBackup, scheduleBackup, setAutoBackup, skipFolder, unskipFolder } from './backup.ts';
import { joinProject, readState, shareProject, syncStatus, unlinkDrive, engineFor } from './sync.ts';

type P = { Params: { project: string } };

const page = (title: string, text: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${title}</title>
<style>body{font:15px system-ui,sans-serif;display:grid;place-items:center;height:90vh;color:#1f2328}main{max-width:460px;text-align:center}</style>
</head><body><main><h2>${title}</h2><p>${text}</p></main></body></html>`;

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function registerGoogle(app: FastifyInstance, readMain: (dir: string) => Promise<string | null>) {
  // Requests that change something must come from SynTeX's own page: a browser sends the Origin
  // of the page making a cross-site request, so another website can't connect or share.
  app.addHook('onRequest', async (req, reply) => {
    if (req.method === 'GET' || req.method === 'HEAD') return;
    if (!/^\/api\/(google\/|projects\/[^/]+\/(gdrive|presence|sync))/.test(req.url) && !req.url.startsWith('/api/gdrive/')) return;
    if (req.headers.origin && !isSameOrigin(req.headers.origin, req.headers.host)) {
      return reply.code(403).send({ error: 'Only SynTeX itself can do this' });
    }
  });

  // A new, duplicated, converted or added project goes to Drive too when automatic backup is on.
  app.addHook('onResponse', async (req, reply) => {
    if (req.method === 'POST' && reply.statusCode < 300 && /^\/api\/projects(\/link|\/[^/]+\/(duplicate|convert))?$/.test(req.url)) scheduleBackup();
  });

  app.get('/api/google/status', async () => {
    const cfg = googleConfig();
    const a = await account();
    return {
      configured: !!cfg,
      /** env: set by environment variables (can't be changed here); file: saved here; builtin: in the app */
      clientSource: cfg?.source ?? null,
      clientId: cfg?.clientId ?? null,
      pickerReady: !!cfg?.apiKey,
      fullDrive: driveScope().endsWith('/drive'),
      connected: !!a,
      driveAccess: a?.driveAccess ?? false,
      email: a?.email ?? null,
      name: a?.name ?? null,
    };
  });

  /** Saves the client id, secret and Picker key entered in the Google Drive dialog. */
  app.put<{ Body: { clientId?: string; clientSecret?: string; apiKey?: string } }>('/api/google/client', async (req) => {
    if (googleConfig()?.source === 'env') {
      throw new HttpError(400, 'The Google client is set by SYNTEX_GOOGLE_* environment variables; change it there.');
    }
    const { clientChanged } = await saveClientConfig(req.body ?? {});
    // A connection made with another client can't be refreshed with this one.
    if (clientChanged) await disconnect();
    return { ok: true };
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
    if (!cfg.apiKey) throw new HttpError(400, 'The Google Picker needs an API key: add it in the Google Drive dialog (see the README).');
    return { token: await accessToken(), apiKey: cfg.apiKey, appId: cfg.appId };
  });

  // Choosing from Drive in the system browser (desktop app): see pick.ts.
  app.post<{ Body: PickRequest }>('/api/google/pick', async (req) => {
    const id = startPick(req.body ?? { kind: 'folder' });
    return { id, url: `http://${req.headers.host}/?pick=${id}` };
  });
  app.get<{ Params: { id: string } }>('/api/google/pick/:id', async (req) => pickRequest(req.params.id));
  app.post<{ Params: { id: string }; Body: { docs?: unknown } }>('/api/google/pick/:id', async (req) => {
    finishPick(req.params.id, req.body?.docs);
    return { ok: true };
  });
  app.get<{ Params: { id: string } }>('/api/google/pick/:id/result', async (req) => ({ docs: pickResult(req.params.id) }));
  app.delete<{ Params: { id: string } }>('/api/google/pick/:id', async (req) => {
    cancelPick(req.params.id);
    return { ok: true };
  });

  // --- Projects -----------------------------------------------------------------

  app.get<P>('/api/projects/:project/sync', async (req) => syncStatus(projectDir(req.params.project)));

  /** Sync now (also after the user granted access to more files in the Picker). */
  app.post<P>('/api/projects/:project/sync', async (req) => {
    const dir = projectDir(req.params.project);
    const e = engineFor(dir);
    if (!e) throw new HttpError(400, 'This project isn\'t shared with Google Drive');
    await e.flush().catch(() => {});
    return e.getStatus();
  });

  app.post<P & { Body: { file?: string | null; line?: number | null } }>('/api/projects/:project/presence', async (req) => {
    const e = engineFor(projectDir(req.params.project));
    const file = typeof req.body?.file === 'string' ? req.body.file.slice(0, 500) : null;
    const line = Number.isInteger(req.body?.line) ? (req.body!.line as number) : null;
    e?.setPresence(file, line);
    return { ok: true };
  });

  app.post<P>('/api/projects/:project/gdrive/share', async (req) => {
    const dir = projectDir(req.params.project);
    const r = await shareProject(req.params.project, dir, await readMain(dir));
    await unskipFolder(dir);
    return r;
  });

  app.delete<P>('/api/projects/:project/gdrive', async (req) => {
    const dir = projectDir(req.params.project);
    if (!readState(dir)) throw new HttpError(404, 'This project isn\'t shared with Google Drive');
    await unlinkDrive(dir);
    // Stopped on purpose: automatic backup leaves it alone from now on.
    await skipFolder(dir);
    return { ok: true };
  });

  // --- Keeping every project in Drive (backup.ts) ------------------------------------

  app.get('/api/gdrive/backup', async () => backupStatus());

  app.put<{ Body: { auto?: boolean } }>('/api/gdrive/backup', async (req) => {
    await setAutoBackup(req.body?.auto === true);
    return backupStatus();
  });

  /** Runs now, retrying projects that failed; answers once it's started. */
  app.post('/api/gdrive/backup/run', async () => {
    void runBackup(true);
    return backupStatus();
  });

  /** Don't back up this project (e.g. the Drive copy with its name is the one to keep). */
  app.post<P>('/api/projects/:project/gdrive/skip', async (req) => {
    await skipFolder(projectDir(req.params.project));
    return backupStatus();
  });

  /** SynTeX projects in Drive, to download the ones not on this computer. */
  app.get('/api/gdrive/projects', async () => ({ projects: await driveProjects() }));

  app.post<{ Body: { folder?: string; target?: string } }>('/api/gdrive/join', async (req) => {
    const target = req.body?.target?.trim() || undefined;
    if (target && !/^([a-zA-Z]:[\\/]|\/)/.test(target)) throw new HttpError(400, 'Enter the full path of an empty folder');
    return { name: await joinProject(req.body?.folder ?? '', target) };
  });
}
