// Built-in terminal: a shell in a pseudo-terminal (node-pty), started in the project's folder
// and connected to the interface over a WebSocket.
//
// Security: the server listens on 127.0.0.1 and checks the Host header, but browsers let any
// website open a WebSocket to 127.0.0.1. A shell must only be reachable from SynTeX's own page,
// so the connection's Origin must be the same origin the request was sent to.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import websocket from '@fastify/websocket';
import { platform } from 'node:os';
import { HttpError, projectDir } from './paths.ts';

type Pty = typeof import('node-pty');
let ptyModule: Promise<Pty> | null = null;

/** Loaded on first use, so the rest of the app works even if the native module is missing. */
function loadPty(): Promise<Pty> {
  ptyModule ??= import('node-pty').then((m) => ((m as { default?: Pty }).default ?? m) as Pty);
  return ptyModule;
}

/** The user's shell; a login shell on Linux and macOS, so PATH matches their own terminal. */
export function defaultShell(env: NodeJS.ProcessEnv = process.env, os = platform()): { file: string; args: string[] } {
  if (os === 'win32') return { file: env.SYNTEX_SHELL ?? 'powershell.exe', args: ['-NoLogo'] };
  return { file: env.SYNTEX_SHELL ?? env.SHELL ?? '/bin/bash', args: ['-l'] };
}

/** True when the page that opened the connection is served from the address it connects to. */
export function isSameOrigin(origin: string | undefined, host: string | undefined): boolean {
  if (!origin || !host) return false;
  try {
    const o = new URL(origin);
    return (o.protocol === 'http:' || o.protocol === 'https:') && o.host.toLowerCase() === host.toLowerCase();
  } catch {
    return false;
  }
}

type ClientMessage = { type: 'input'; data: string } | { type: 'resize'; cols: number; rows: number };

const clampSize = (n: unknown, max: number) => Math.max(2, Math.min(max, Math.floor(Number(n) || 0)));

export async function registerTerminal(app: FastifyInstance) {
  await app.register(websocket, { options: { maxPayload: 1024 * 1024 } });

  app.get<{ Params: { project: string }; Querystring: { cols?: string; rows?: string } }>(
    '/api/projects/:project/terminal',
    {
      websocket: true,
      // Checked before the upgrade, so a refused page never gets a socket
      preValidation: async (req: FastifyRequest<{ Params: { project: string } }>, reply) => {
        if (!isSameOrigin(req.headers.origin, req.headers.host)) {
          return reply.code(403).send({ error: 'The terminal can only be opened from SynTeX itself' });
        }
        try {
          projectDir(req.params.project);
        } catch (e) {
          return reply.code(e instanceof HttpError ? e.status : 404).send({ error: (e as Error).message });
        }
      },
    },
    async (socket, req) => {
      const cwd = projectDir(req.params.project);
      let pty: Pty;
      try {
        pty = await loadPty();
      } catch (e) {
        socket.send(`\r\nThe terminal needs the node-pty module, which couldn't be loaded:\r\n${(e as Error).message}\r\n`);
        socket.close(1011, 'node-pty missing');
        return;
      }
      const { file, args } = defaultShell();
      let term: import('node-pty').IPty;
      try {
        term = pty.spawn(file, args, {
          name: 'xterm-256color',
          cols: clampSize(req.query.cols ?? 80, 1000),
          rows: clampSize(req.query.rows ?? 24, 500),
          cwd,
          env: { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: 'SynTeX' } as Record<string, string>,
        });
      } catch (e) {
        socket.send(`\r\nCouldn't start ${file}: ${(e as Error).message}\r\n`);
        socket.close(1011, 'spawn failed');
        return;
      }

      term.onData((data) => {
        if (socket.readyState === socket.OPEN) socket.send(data);
      });
      term.onExit(({ exitCode }) => {
        if (socket.readyState === socket.OPEN) socket.close(1000, `exit ${exitCode}`);
      });
      socket.on('message', (raw: Buffer | string) => {
        let msg: ClientMessage;
        try {
          msg = JSON.parse(String(raw));
        } catch {
          return;
        }
        if (msg.type === 'input' && typeof msg.data === 'string') term.write(msg.data);
        else if (msg.type === 'resize') term.resize(clampSize(msg.cols, 1000), clampSize(msg.rows, 500));
      });
      socket.on('close', () => {
        try {
          term.kill();
        } catch {
          /* already gone */
        }
      });
    },
  );
}
