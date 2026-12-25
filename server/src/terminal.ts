// Built-in terminal: a shell in a pseudo-terminal (node-pty), started in the project's folder
// and connected to the interface over a WebSocket. It can also start a coding agent (Claude Code,
// Antigravity, … see agents.ts) with a request about selected text as its first message.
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
import { agentChoice, agentEnv, agentList, agentModels, agentShellArgs, commandPrompt, findAgent } from './agents.ts';
import { findTectonic } from './compiler.ts';
import { HttpError, projectDir } from './paths.ts';

type Pty = typeof import('node-pty');
let ptyModule: Promise<Pty> | null = null;

interface ActiveTerminal {
  term: () => import('node-pty').IPty | null;
  done: () => Promise<void>;
  close: () => void;
}
const activeTerminals = new Set<ActiveTerminal>();

/** Kills all open terminal PTYs and cleans up their temp prompt files (used on shutdown). */
export function stopTerminals() {
  for (const entry of activeTerminals) {
    void entry.done();
    try {
      entry.term()?.kill();
    } catch {
      /* already gone */
    }
    try {
      entry.close();
    } catch {
      /* ignore */
    }
  }
  activeTerminals.clear();
}
process.once('exit', stopTerminals);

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
  | { type: 'start'; cols?: number; rows?: number; agent?: { id?: string; model?: string; effort?: string; task?: SelectionTask } }
  | { type: 'input'; data: string }
  | { type: 'resize'; cols: number; rows: number };

const clampSize = (n: unknown, max: number) => Math.max(2, Math.min(max, Math.floor(Number(n) || 0)));

export async function registerTerminal(app: FastifyInstance) {
  await app.register(websocket, { options: { maxPayload: 1024 * 1024 } });

  app.get('/api/agents', async () => ({ agents: await agentList() }));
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
      let cwd: string;
      try {
        cwd = projectDir(req.params.project);
      } catch (e) {
        if (socket.readyState === socket.OPEN) {
          socket.send(`\r\n${(e as Error).message}\r\n`);
          socket.close(1008, 'project unavailable');
        }
        return;
      }
      let term: import('node-pty').IPty | null = null;
      let starting = false;
      /** Removes the file a long request to an agent was put in */
      let done = async () => {};
      const entry: ActiveTerminal = {
        term: () => term,
        done: () => done(),
        close: () => {
          if (socket.readyState === socket.OPEN) socket.close(1001, 'server stopping');
        },
      };
      activeTerminals.add(entry);

      const start = async (msg: Extract<ClientMessage, { type: 'start' }>) => {
        starting = true;
        let pty: Pty;
        try {
          pty = await loadPty();
        } catch (e) {
          if (socket.readyState === socket.OPEN) {
            socket.send(`\r\nThe terminal needs the node-pty module, which couldn't be loaded:\r\n${(e as Error).message}\r\n`);
            socket.close(1011, 'node-pty missing');
          }
          return;
        }
        const shell = defaultShell();
        const env: Record<string, string> = { ...(process.env as Record<string, string>), TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: 'SynTeX' };
        let args = shell.args;
        // An agent with a request about selected text as its first message, or on its own (from the
        // terminal's header)
        const choice = msg.agent ? agentChoice(msg.agent.id, msg.agent.model, msg.agent.effort) : null;
        if (choice) {
          const task = asTask(msg.agent?.task);
          let prompt = task ? selectionPrompt(task) : undefined;
          if (prompt !== undefined) ({ prompt, done } = await commandPrompt(choice, prompt, cwd));
          Object.assign(env, agentEnv(choice, prompt));
          args = agentShellArgs(choice, shell, platform(), prompt !== undefined);
        }
        if (socket.readyState !== socket.OPEN) return void done(); // closed meanwhile
        try {
          term = pty.spawn(shell.file, args, {
            name: 'xterm-256color',
            cols: clampSize(msg.cols ?? 80, 1000),
            rows: clampSize(msg.rows ?? 24, 500),
            cwd,
            env,
          });
        } catch (e) {
          if (socket.readyState === socket.OPEN) {
            socket.send(`\r\nCouldn't start ${shell.file}: ${(e as Error).message}\r\n`);
            socket.close(1011, 'spawn failed');
          }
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
          // `term` stays: closing the socket kills it, which on Windows also ends its console process
          // (conhost). Until then a write or resize throws, which is caught below.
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
          if (starting) return;
          start(msg).catch((e: Error) => {
            if (socket.readyState !== socket.OPEN) return;
            socket.send(`\r\nCouldn't start the terminal: ${e.message}\r\n`);
            socket.close(1011, 'start failed');
          });
          return;
        }
        try {
          if (msg.type === 'input' && typeof msg.data === 'string') term?.write(msg.data);
          else if (msg.type === 'resize') term?.resize(clampSize(msg.cols, 1000), clampSize(msg.rows, 500));
        } catch {
          /* the shell has just ended */
        }
      });
      socket.on('close', () => {
        activeTerminals.delete(entry);
        void done();
        try {
          term?.kill();
        } catch {
          /* already gone */
        }
      });
    },
  );
}
