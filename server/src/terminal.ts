// Built-in terminal: a shell in a pseudo-terminal (node-pty), started in the project's folder
// and connected to the interface over a WebSocket. It can also start a coding agent (Claude Code,
// Antigravity, … see agents.ts) with the compile problems as its first message.
//
// Security: the server listens on 127.0.0.1 and checks the Host header, but browsers let any
// website open a WebSocket to 127.0.0.1. A shell must only be reachable from SynTeX's own page,
// so the connection's Origin must be the same origin the request was sent to.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import websocket from '@fastify/websocket';
import { chmodSync, existsSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { platform } from 'node:os';
import { dirname, join } from 'node:path';
import { agentChoice, agentEnv, agentList, agentModels, agentShellArgs, findAgent } from './agents.ts';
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

/** The agent's first message: the problems, the main file and how to compile. */
export function agentPrompt(main: string, diagnostics: Diagnostic[], tectonic: string | null = findTectonic()): string {
  const list = diagnostics.slice(0, 60).map((d) => {
    const where = d.file ? `${d.file}${d.line != null ? `:${d.line}` : ''}` : '(no file)';
    const msg = d.message.length > 400 ? `${d.message.slice(0, 400)}…` : d.message;
    return `- ${d.severity}: ${where}: ${msg}`;
  });
  if (diagnostics.length > 60) list.push(`- …and ${diagnostics.length - 60} more`);
  const compile = tectonic
    ? `To check your changes, compile with: "${tectonic}" --outdir .syntex/agent-build --keep-logs ${main}\n  Use that output folder, not .syntex/build (SynTeX compiles there itself).`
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

/** Text the user selected in the editor and what they asked the agent to do with it */
export interface SelectionTask {
  file: string;
  fromLine: number;
  toLine: number;
  text: string;
  instruction: string;
  main?: string;
}

const MAX_SELECTION = 20000;

/** The agent's first message for a request about selected text ("Ask the agent about this…"). */
export function selectionPrompt(task: SelectionTask, tectonic: string | null = findTectonic()): string {
  const text = task.text.length > MAX_SELECTION ? `${task.text.slice(0, MAX_SELECTION)}\n[…cut: the selection is longer]` : task.text;
  const lines = task.fromLine === task.toLine ? `line ${task.fromLine}` : `lines ${task.fromLine}–${task.toLine}`;
  const compile =
    tectonic && task.main
      ? `To check your changes, compile with: "${tectonic}" --outdir .syntex/agent-build --keep-logs ${task.main}\n  Use that output folder, not .syntex/build (SynTeX compiles there itself).`
      : 'Compiling to check is optional.';
  return `SynTeX, the LaTeX editor this project is open in, sends you text the user selected, with their request.

File: ${task.file} (${lines})
Selected text:
<<<
${text}
>>>

Request: ${task.instruction.trim()}

Guidelines:
- Edit ${task.file} directly. Change what the request asks for and leave the rest as it is.
- Keep the LaTeX valid; keep citation keys, labels and numbers unless the request is about them.
- ${compile}
- Don't change anything inside .syntex/. SynTeX reloads edited files in its editor on its own.
- At the end, say briefly what you changed.`;
}

const asTask = (t: unknown): SelectionTask | null => {
  const o = t as Partial<SelectionTask> | null;
  if (!o || typeof o.file !== 'string' || typeof o.text !== 'string' || typeof o.instruction !== 'string' || !o.instruction.trim()) return null;
  const line = (n: unknown) => (Number.isInteger(n) && (n as number) > 0 ? (n as number) : 1);
  return {
    file: o.file,
    fromLine: line(o.fromLine),
    toLine: Math.max(line(o.fromLine), line(o.toLine)),
    text: o.text,
    instruction: o.instruction.slice(0, 4000),
    main: typeof o.main === 'string' ? o.main : undefined,
  };
};

type ClientMessage =
  | { type: 'start'; cols?: number; rows?: number; agent?: { id?: string; model?: string; effort?: string; main?: string; diagnostics?: Diagnostic[]; task?: SelectionTask } }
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

  app.get('/api/agents', async () => ({ agents: agentList() }));
  app.get<{ Params: { id: string } }>('/api/agents/:id/models', async (req, reply) => {
    const agent = findAgent(req.params.id);
    if (!agent) return reply.code(404).send({ error: 'Unknown agent' });
    return { models: await agentModels(agent) };
  });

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
        // An agent with the compile problems or a request about selected text as its first message, or on its
        // own (from the terminal's header)
        const choice = msg.agent ? agentChoice(msg.agent.id, msg.agent.model, msg.agent.effort) : null;
        if (choice) {
          const task = asTask(msg.agent?.task);
          const prompt = task
            ? selectionPrompt(task)
            : msg.agent?.main
              ? agentPrompt(msg.agent.main, asDiagnostics(msg.agent.diagnostics))
              : undefined;
          Object.assign(env, agentEnv(choice, prompt));
          args = agentShellArgs(choice, shell, platform(), prompt !== undefined);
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
