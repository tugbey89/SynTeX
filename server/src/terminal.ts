// Built-in terminal: a shell in a pseudo-terminal (node-pty), started in the project's folder
// and connected to the interface over a WebSocket. It can also start Claude Code with the
// compile problems as its first message.
//
// Security: the server listens on 127.0.0.1 and checks the Host header, but browsers let any
// website open a WebSocket to 127.0.0.1. A shell must only be reachable from SynTeX's own page,
// so the connection's Origin must be the same origin the request was sent to.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import websocket from '@fastify/websocket';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { platform } from 'node:os';
import { dirname, join } from 'node:path';
import type { Diagnostic } from './compiler.ts';
import { findTectonic } from './compiler.ts';
import { HttpError, projectDir } from './paths.ts';

type Pty = typeof import('node-pty');
let ptyModule: Promise<Pty> | null = null;

/** Loaded on first use, so the rest of the app works even if the native module is missing. */
function loadPty(): Promise<Pty> {
  ptyModule ??= Promise.resolve()
    .then(makeSpawnHelperExecutable)
    .then(() => import('node-pty'))
    .then((m) => ((m as { default?: Pty }).default ?? m) as Pty);
  return ptyModule;
}

/**
 * On macOS node-pty starts shells through a small `spawn-helper` program, but npm installs its
 * prebuilt copy without the executable bit ("posix_spawnp failed"). Sets it if it's missing; in
 * the packaged app the helper lies in app.asar.unpacked, where node-pty itself looks for it.
 */
export function makeSpawnHelperExecutable() {
  if (platform() !== 'darwin') return;
  try {
    const dir = dirname(createRequire(import.meta.url).resolve('node-pty/package.json')).replace(/\.asar([/\\])/, '.asar.unpacked$1');
    for (const sub of [`prebuilds/darwin-${process.arch}`, 'build/Release']) {
      const helper = join(dir, sub, 'spawn-helper');
      if (existsSync(helper) && !(statSync(helper).mode & 0o111)) chmodSync(helper, 0o755);
    }
  } catch {
    /* node-pty missing, or a read-only install: loading it reports the problem */
  }
}

/** The user's shell; a login shell on Linux and macOS, so PATH matches their own terminal. */
export function defaultShell(env: NodeJS.ProcessEnv = process.env, os = platform()): { file: string; args: string[] } {
  if (os === 'win32') return { file: env.SYNTEX_SHELL ?? 'powershell.exe', args: ['-NoLogo'] };
  return { file: env.SYNTEX_SHELL ?? env.SHELL ?? '/bin/bash', args: ['-l'] };
}

/**
 * Shell arguments that run Claude Code with the prompt in $SYNTEX_CLAUDE_PROMPT, then leave an
 * ordinary shell. The prompt goes through an environment variable, never through the command
 * line text, so nothing in it (quotes, $, backticks from an error message) runs as shell code.
 */
export function claudeShellArgs(shell: { file: string; args: string[] }, os = platform()): string[] {
  if (os === 'win32') return [...shell.args, '-NoExit', '-Command', '& claude $env:SYNTEX_CLAUDE_PROMPT'];
  const self = `'${shell.file.replace(/'/g, `'\\''`)}'`;
  return ['-l', '-c', `claude "$SYNTEX_CLAUDE_PROMPT"; exec ${self} -l`];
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

let claudeFound: boolean | null = null;

/** Whether the `claude` command is on the PATH of the user's login shell (checked once). */
export function hasClaudeCode(): boolean {
  if (claudeFound !== null) return claudeFound;
  const shell = defaultShell();
  const r =
    platform() === 'win32'
      ? spawnSync('where', ['claude'], { timeout: 5000, windowsHide: true })
      : spawnSync(shell.file, ['-l', '-c', 'command -v claude'], { timeout: 5000 });
  claudeFound = r.status === 0 && String(r.stdout).trim().length > 0;
  return claudeFound;
}

/** The first message for Claude Code: the problems, the main file and how to compile. */
export function claudePrompt(main: string, diagnostics: Diagnostic[], tectonic: string | null = findTectonic()): string {
  const list = diagnostics.slice(0, 60).map((d) => {
    const where = d.file ? `${d.file}${d.line != null ? `:${d.line}` : ''}` : '(no file)';
    const msg = d.message.length > 400 ? `${d.message.slice(0, 400)}…` : d.message;
    return `- ${d.severity}: ${where}: ${msg}`;
  });
  if (diagnostics.length > 60) list.push(`- …and ${diagnostics.length - 60} more`);
  const compile = tectonic
    ? `To check your changes, compile with: "${tectonic}" --outdir .syntex/claude-build --keep-logs ${main}\n  Use that output folder, not .syntex/build (SynTeX compiles there itself).`
    : 'Tectonic, the LaTeX engine SynTeX uses, was not found, so you cannot compile to check.';
  return `SynTeX, the LaTeX editor this project is open in, compiled it and reported the problems below. Please fix them in the source files with the smallest possible changes.

Main file: ${main} (compiled with Tectonic, XeTeX engine)
Problems:
${list.join('\n')}

Guidelines:
- Don't change the scientific content, numbers, citation keys or labels unless they cause a problem.
- Some warnings are harmless or have no fix in the source; say so instead of changing anything.
- Known fixes: "Object @figure.N already defined" (revtex with hyperref) is fixed by \\hypersetup{hypertexnames=false} right after \\usepackage{hyperref}. A BibTeX "repeated entry" can be deleted from that .bib file, because BibTeX ignores it.
- ${compile}
- Don't change anything inside .syntex/. SynTeX reloads edited files in its editor on its own.
- At the end, list each problem briefly: fixed, harmless, or what the user should do.`;
}

type ClientMessage =
  | { type: 'start'; cols?: number; rows?: number; claude?: { main?: string; diagnostics?: Diagnostic[] } }
  | { type: 'input'; data: string }
  | { type: 'resize'; cols: number; rows: number };

const clampSize = (n: unknown, max: number) => Math.max(2, Math.min(max, Math.floor(Number(n) || 0)));

const asDiagnostics = (list: unknown): Diagnostic[] =>
  (Array.isArray(list) ? list : [])
    .filter((d) => d && typeof d.message === 'string')
    .map((d) => ({
      severity: d.severity === 'error' ? 'error' : 'warning',
      file: typeof d.file === 'string' ? d.file : null,
      line: Number.isInteger(d.line) ? d.line : null,
      message: d.message,
    }));

export async function registerTerminal(app: FastifyInstance) {
  await app.register(websocket, { options: { maxPayload: 1024 * 1024 } });

  app.get('/api/claude-code', async () => ({ installed: hasClaudeCode() }));

  app.get<{ Params: { project: string } }>(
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
    (socket, req) => {
      const cwd = projectDir(req.params.project);
      let term: import('node-pty').IPty | null = null;
      let starting = false;

      const start = async (msg: Extract<ClientMessage, { type: 'start' }>) => {
        starting = true;
        let pty: Pty;
        try {
          pty = await loadPty();
        } catch (e) {
          socket.send(`\r\nThe terminal needs the node-pty module, which couldn't be loaded:\r\n${(e as Error).message}\r\n`);
          socket.close(1011, 'node-pty missing');
          return;
        }
        const shell = defaultShell();
        const env: Record<string, string> = { ...(process.env as Record<string, string>), TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: 'SynTeX' };
        let args = shell.args;
        if (msg.claude?.main) {
          env.SYNTEX_CLAUDE_PROMPT = claudePrompt(msg.claude.main, asDiagnostics(msg.claude.diagnostics));
          args = claudeShellArgs(shell);
        }
        try {
          term = pty.spawn(shell.file, args, {
            name: 'xterm-256color',
            cols: clampSize(msg.cols ?? 80, 1000),
            rows: clampSize(msg.rows ?? 24, 500),
            cwd,
            env,
          });
        } catch (e) {
          socket.send(`\r\nCouldn't start ${shell.file}: ${(e as Error).message}\r\n`);
          socket.close(1011, 'spawn failed');
          return;
        }
        if (socket.readyState !== socket.OPEN) {
          term.kill();
          return;
        }
        term.onData((data) => {
          if (socket.readyState === socket.OPEN) socket.send(data);
        });
        term.onExit(({ exitCode }) => {
          if (socket.readyState === socket.OPEN) socket.close(1000, `exit ${exitCode}`);
        });
      };

      // Attached right away so no early message is lost; the shell starts on the "start" message.
      socket.on('message', (raw: Buffer | string) => {
        let msg: ClientMessage;
        try {
          msg = JSON.parse(String(raw));
        } catch {
          return;
        }
        if (msg.type === 'start') {
          if (!starting) void start(msg);
        } else if (msg.type === 'input' && typeof msg.data === 'string') term?.write(msg.data);
        else if (msg.type === 'resize') term?.resize(clampSize(msg.cols, 1000), clampSize(msg.rows, 500));
      });
      socket.on('close', () => {
        try {
          term?.kill();
        } catch {
          /* already gone */
        }
      });
    },
  );
}
