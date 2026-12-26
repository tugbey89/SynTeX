/**
 * Runs an AI option's request through a coding agent on this computer (Claude Code, Antigravity,
 * Gemini CLI, Codex) instead of an API: the agent answers once in print mode, under its own
 * sign-in, and its answer is used like an API model's.
 *
 * It runs in an empty temporary folder, so it can't see or change the project; everything it
 * needs is in the prompt.
 */
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { platform, tmpdir } from 'node:os';
import { join } from 'node:path';
import { agentChoice, agentEnv, agentPrintArgs, installedAgents, promptFits } from '../agents.ts';
import { HttpError } from '../paths.ts';
import { defaultShell } from '../terminal.ts';
import type { AiRoute } from './client.ts';
import type { Prompt } from './llm.ts';

type AgentRoute = Extract<AiRoute, { via: 'agent' }>;


/** An agent that hasn't answered by then is stopped. */
const TIMEOUT_MS = 10 * 60_000;
/** An agent's reason for stopping isn't longer than this */
const MAX_REASON = 1000;

/** The system prompt and the request as one message, as agents take no separate system prompt. */
export function agentMessage(prompt: Prompt, answer = 'the answer'): string {
  return `${prompt.system}

${prompt.user}

Reply with ${answer} only: no introduction, no description of your steps. Don't use tools and don't create or change any files.`;
}

/** Terminal colours and cursor codes some agents print even when not on a terminal. */
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07/g;

export const agentName = (route: AgentRoute) => agentChoice(route.agent, route.model, route.effort)?.agent.name ?? route.agent;

/** Streams the agent's answer as it prints it. */
export async function* runAgent(route: AgentRoute, message: string, signal?: AbortSignal): AsyncGenerator<string> {
  const choice = agentChoice(route.agent, route.model, route.effort);
  if (!choice) throw new HttpError(400, `Unknown agent: ${route.agent}`);
  const name = choice.agent.name;
  if (!(await installedAgents()).has(choice.agent.id)) {
    throw new HttpError(400, `${name} isn't installed on this computer (${choice.agent.site}). Choose another one in AI settings.`);
  }

  const cwd = await mkdtemp(join(tmpdir(), 'syntex-ai-'));
  let prompt = message;
  try {
    if (!(await promptFits(choice, message))) {
      await writeFile(join(cwd, 'request.md'), message);
      prompt = 'Read the whole file request.md in the current folder and do exactly what it asks (reading that file is the only tool use needed). Reply with what it asks for only.';
    }
    yield* agentProcess({ name, args: agentPrintArgs(choice, defaultShell()), env: agentEnv(choice, prompt), cwd, timeoutMs: TIMEOUT_MS, signal });
  } finally {
    await rm(cwd, { recursive: true, force: true }).catch(() => {});
  }
}

interface ProcessOptions {
  /** The agent's name, for messages */
  name: string;
  /** Arguments for the user's shell, which runs the agent */
  args: string[];
  env: Record<string, string>;
  cwd: string;
  timeoutMs: number;
  /** Stops the agent at once */
  signal?: AbortSignal;
}

/** Runs the agent and gives its output as it comes; a failure ends with an error that says why. */
export async function* agentProcess({ name, args, env, cwd, timeoutMs, signal }: ProcessOptions): AsyncGenerator<string> {
  if (signal?.aborted) return;
  const win = platform() === 'win32';
  const child = spawn(defaultShell().file, args, {
    cwd,
    env: { ...process.env, ...env, NO_COLOR: '1' },
    // Its own process group, so stopping it also stops what it started
    detached: !win,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exited = new Promise<number | null>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) => resolve(code));
  });
  exited.catch(() => {}); // reported where it's awaited
  let killTimer: ReturnType<typeof setTimeout> | null = null;
  const stop = () => {
    if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return;
    try {
      // Windows has no process groups: end PowerShell and the agent it started
      if (win) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => child.kill());
      else process.kill(-child.pid, 'SIGTERM');
    } catch {
      /* already gone */
    }
    if (!win && !killTimer) {
      killTimer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null && child.pid !== undefined) {
          try {
            process.kill(-child.pid, 'SIGKILL');
          } catch {
            /* already gone */
          }
        }
        child.stdout.destroy();
      }, 2500);
      killTimer.unref();
    }
  };
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    stop();
  }, timeoutMs);
  const onAbort = () => {
    stop();
    child.stdout.destroy();
  };
  signal?.addEventListener('abort', onAbort);
  let errors = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (d: string) => {
    errors = (errors + d).slice(-4000);
  });

  try {
    child.stdout.setEncoding('utf8');
    let any = false;
    /** The start of the answer: an agent may say there why it stopped (Claude Code does when a usage limit is reached) */
    let said = '';
    try {
      for await (const chunk of child.stdout as AsyncIterable<string>) {
        const text = chunk.replace(ANSI, '').replace(/\r/g, '');
        if (!text) continue;
        any = true;
        if (said.length <= MAX_REASON) said += text;
        yield text;
      }
    } catch (e) {
      // Destroying stdout on abort/timeout can raise a premature close error; handle below.
      if (!signal?.aborted && !timedOut) throw e;
    }
    const code = await exited;
    if (signal?.aborted) return;
    if (timedOut) throw new HttpError(504, `${name} didn't answer within ${timeoutMs / 60_000} minutes.`);
    if (code !== 0 || !any) {
      // A longer text is a part of the answer, not a reason
      const reason = errors.replace(ANSI, '').trim() || (said.length <= MAX_REASON ? said.trim() : '');
      const detail = reason.split('\n').slice(-6).join('\n');
      throw new HttpError(
        502,
        `${name} ${code !== 0 ? `stopped with an error (exit code ${code})` : 'gave no answer'}${detail ? `:\n${detail}` : '.'}` +
          (/log(ged)? ?in|sign(ed)? ?in|auth|credential/i.test(detail) ? `\nSign in to ${name} in the terminal first.` : ''),
      );
    }
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
    stop(); // the request was cancelled (dialog closed) while it was still running
    if (child.exitCode === null && child.signalCode === null) {
      let grace: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        exited.catch(() => null),
        new Promise((r) => {
          grace = setTimeout(r, 3000);
          grace.unref();
        }),
      ]);
      clearTimeout(grace);
    }
    if (killTimer) clearTimeout(killTimer);
  }
}

/** The JSON object in an agent's answer (it may come in a code fence or with a sentence around it). */
export function jsonFromText(text: string): unknown {
  const fenced = /```(?:json)?\s*\n([\s\S]*?)\n```/.exec(text);
  const body = fenced ? fenced[1] : text;
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('no JSON object');
  return JSON.parse(body.slice(start, end + 1));
}
