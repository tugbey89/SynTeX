/**
 * The AI assistant's conversation with a coding agent (Claude Code or Antigravity), which answers
 * questions and works on the project's files without its terminal screen. Each message runs the program once in print mode
 * in the project folder, with JSON-lines output; the next message continues the same conversation
 * (Claude `--resume`, Antigravity `--conversation`).
 *
 * The agent may edit files (unless the message is only to be answered) but not run commands: nobody
 * could answer its permission questions here.
 * The project's text files are read before and after, so the interface can show what changed and
 * undo it, and the earlier texts also go to the files' History.
 */
import { describePassage, type PdfPassage } from '../../../shared/pdfPassage.ts';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { agentChatArgs, agentChoice, agentEnv, commandPrompt, installedAgents, type AgentChoice } from '../agents.ts';
import { recordVersion } from '../history.ts';
import { HttpError, safeJoin } from '../paths.ts';
import { readTextFile, writeTextFile } from '../text.ts';
import { defaultShell } from '../terminal.ts';
import { agentProcess } from './agentRun.ts';

export interface FileChange {
  path: string;
  kind: 'edited' | 'created' | 'deleted';
  /** The text before and after; missing for files that aren't text (figures …), which can't be undone */
  before?: string;
  after?: string;
}

export type ChatEvent =
  /** The run's id (for undo), and the conversation to continue with the next message */
  | { t: 'run'; id: string }
  | { t: 'session'; id: string }
  | { t: 'delta'; text: string }
  /** What the agent is doing: "Edit", "main.tex" */
  | { t: 'tool'; name: string; file?: string }
  | { t: 'changes'; files: FileChange[] }
  | { t: 'done'; stopped?: boolean }
  | { t: 'error'; message: string };

export interface ChatInput {
  agent?: string;
  model?: string;
  effort?: string;
  message?: string;
  /** The conversation to continue */
  session?: string;
  /** The author undid the changes of the previous message */
  undone?: boolean;
  /** Answer without changing any file */
  answerOnly?: boolean;
  /**
   * What the assistant's window shows but this conversation hasn't seen: quick edits of a passage,
   * and messages answered by another agent or an API model. Oldest first.
   */
  earlier?: { question: string; answer: string }[];
  /** The file open in the editor, and the project's main file */
  file?: string;
  main?: string;
  selection?: { text: string; fromLine: number; toLine: number };
  /** A passage selected in the PDF that the message is about */
  pdf?: PdfPassage;
}

/** One state of the project's files: the text of text files, size and time of the others. */
export interface Snapshot {
  text: Map<string, string>;
  other: Map<string, string>;
}

const TIMEOUT_MS = 60 * 60_000;
const MAX_MESSAGE = 8_000;
const MAX_SELECTION = 8_000;
/** Earlier messages: each text, and all together (Windows takes 32,000 characters as a command line) */
const MAX_EARLIER_TEXT = 1_500;
const MAX_EARLIER = 6_000;
const SESSION_RE = /^[A-Za-z0-9][\w-]{0,99}$/;

const str = (v: unknown) => (typeof v === 'string' ? v : '');
/** A path or name put on a line of its own in the message */
const oneLine = (v: unknown) => str(v).replace(/[\r\n]+/g, ' ').slice(0, 500);

/** The latest of the earlier messages that fit, oldest first */
function earlierText(earlier: unknown): string {
  const cut = (s: string) => (s.length > MAX_EARLIER_TEXT ? `${s.slice(0, MAX_EARLIER_TEXT)} [… cut]` : s);
  const out: string[] = [];
  let size = 0;
  for (const e of (Array.isArray(earlier) ? earlier : []).toReversed()) {
    if (typeof e?.question !== 'string' || typeof e?.answer !== 'string') continue;
    const text = `Author: ${cut(e.question)}\nAssistant: ${cut(e.answer)}`;
    size += text.length;
    if (size > MAX_EARLIER) break;
    out.unshift(text);
  }
  return out.join('\n\n');
}

/** What the agent is sent: where it is (first message only), what the user has open, and the request. */
export function chatMessage(input: ChatInput): string {
  const request = str(input.message).trim();
  if (!request) throw new HttpError(400, 'Write what the agent should do first.');
  if (request.length > MAX_MESSAGE) throw new HttpError(413, `The request is too long (at most ${MAX_MESSAGE} characters).`);
  const parts: string[] = [];
  if (!input.session) {
    parts.push(`You work inside SynTeX, the LaTeX editor this project is open in. The current folder is the project${input.main ? `; its main file is ${oneLine(input.main)}` : ''}. The author writes to you from a chat box and sees your replies and a list of the changes you made.

Guidelines:
- When a change is asked for, edit the project's files directly. Change what the request asks for and leave the rest as it is. When only a question is asked, answer it and change nothing.
- You can read, search and edit files, but not run commands, so don't try to; SynTeX compiles the project itself.
- Keep the LaTeX valid; keep citation keys, labels and numbers unless the request is about them. Never invent results or references.
- Work only inside this folder, and don't touch .syntex/ or .git/.
- You can't be asked questions while you work, nor ask for permission. If something important is unclear, ask in your reply and wait for the next message.
- Reply in the language of the request, briefly: what you changed and in which files. Light Markdown, no tables.`);
  }
  if (input.session && input.undone) parts.push('The author undid the file changes you made for the previous request, so the files are as they were before it.');
  const earlier = earlierText(input.earlier);
  if (earlier) parts.push(`Earlier in the same chat box, answered by another assistant (for context; the files may already include it):\n<<<\n${earlier}\n>>>`);
  if (input.file) parts.push(`File open in the editor: ${oneLine(input.file)}`);
  const sel = str(input.selection?.text);
  if (sel.trim()) {
    const text = sel.length > MAX_SELECTION ? `${sel.slice(0, MAX_SELECTION)}\n[… cut: the selection is longer]` : sel;
    parts.push(`Text selected in it (lines ${Number(input.selection!.fromLine) || 1}–${Number(input.selection!.toLine) || 1}):\n<<<\n${text}\n>>>`);
  }
  const passage = describePassage(input.pdf);
  if (passage) parts.push(passage);
  if (input.answerOnly) {
    parts.push("The author wants only an answer to this message: you can read the files but not change them this time. If a change is needed, say what you would change and where; don't ask for permission.");
  }
  parts.push(`Request: ${request}`);
  return parts.join('\n\n');
}

/** The programs' own bookkeeping, not work to show */
const HIDDEN_TOOLS = new Set(['ToolSearch', 'TodoWrite', 'finish']);

type Parsed = { t: 'session'; id: string } | { t: 'delta'; text: string } | { t: 'tool'; name: string; file?: string };

/**
 * Reads an agent's JSON lines. Formats checked by running the programs (December 2026); lines that
 * aren't JSON (a login shell's greeting) and unknown events are skipped.
 */
export class ChatParser {
  /** The final result, once the agent reported it */
  result: { ok: boolean; error: string; denied: boolean } | null = null;
  private buf = '';
  private any = false;
  /** Claude: text of the current message already came in pieces */
  private streamed = false;
  /** A tool ran since the last text: the next text starts a new paragraph */
  private gap = false;

  constructor(private agent: string) {}

  /** Output as it arrives, in pieces of any size */
  feed(chunk: string): Parsed[] {
    this.buf += chunk;
    const lines = this.buf.split('\n');
    this.buf = lines.pop()!;
    return lines.flatMap((l) => this.line(l));
  }

  end(): Parsed[] {
    const rest = this.buf;
    this.buf = '';
    return this.line(rest);
  }

  private line(line: string): Parsed[] {
    const s = line.trim();
    if (!s.startsWith('{')) return [];
    try {
      const o = JSON.parse(s);
      return this.agent === 'claude' ? this.claude(o) : this.agy(o);
    } catch {
      return []; // not JSON, or an unexpected shape: never ends the conversation
    }
  }

  private text(text: string): Parsed[] {
    if (!text) return [];
    const t = this.gap && this.any ? `\n\n${text.replace(/^\n+/, '')}` : text;
    this.gap = false;
    this.any = true;
    return [{ t: 'delta', text: t }];
  }

  private tool(name: string, params: Record<string, unknown> = {}): Parsed[] {
    this.gap = true;
    if (!name || HIDDEN_TOOLS.has(name)) return [];
    const file = [params.file_path, params.Path, params.path, params.notebook_path].find((v) => typeof v === 'string') as string | undefined;
    return [{ t: 'tool', name, file }];
  }

  private claude(o: Record<string, any>): Parsed[] {
    // A subagent's own messages aren't part of the answer
    if (o.parent_tool_use_id) return [];
    switch (o.type) {
      case 'system':
        return o.subtype === 'init' && o.session_id ? [{ t: 'session', id: String(o.session_id) }] : [];
      case 'stream_event': {
        const ev = o.event ?? {};
        if (ev.type === 'message_start') this.streamed = false;
        if (ev.type !== 'content_block_delta' || ev.delta?.type !== 'text_delta') return [];
        this.streamed = true;
        return this.text(String(ev.delta.text ?? ''));
      }
      case 'assistant': {
        // An API failure comes as a message too; the result repeats it as the error
        if (o.message?.model === '<synthetic>') return [];
        const out: Parsed[] = [];
        for (const b of o.message?.content ?? []) {
          if (b.type === 'text' && !this.streamed) out.push(...this.text(String(b.text ?? '')));
          else if (b.type === 'tool_use') out.push(...this.tool(String(b.name ?? ''), b.input ?? {}));
        }
        return out;
      }
      case 'result': {
        const ok = o.subtype === 'success' && !o.is_error;
        this.result = { ok, error: ok ? '' : String(o.result || o.errors?.join('\n') || o.subtype || 'error'), denied: !!o.permission_denials?.length };
        return ok && !this.any ? this.text(String(o.result ?? '')) : [];
      }
    }
    return [];
  }

  private agy(o: Record<string, any>): Parsed[] {
    switch (o.event) {
      case 'init':
        return o.conversation_id ? [{ t: 'session', id: String(o.conversation_id) }] : [];
      case 'step_update': {
        const step = o.step_update ?? {};
        if (step.step_type === 'agent_response') return this.text(String(step.text_delta ?? ''));
        if (step.step_type === 'tool' && String(step.state).toUpperCase() === 'ACTIVE') {
          return this.tool(String(step.tool_name ?? step.tool_info?.name ?? ''), step.tool_info?.parameters ?? {});
        }
        return [];
      }
      case 'result': {
        const r = o.result ?? {};
        const ok = String(r.status).toUpperCase() === 'SUCCESS';
        this.result = { ok, error: ok ? '' : String(r.error || r.message || r.response || r.status || 'error'), denied: !!r.denied_actions?.length };
        return ok && !this.any ? this.text(String(r.response ?? '')) : [];
      }
    }
    return [];
  }
}

/** What differs between two states of the project. */
export function compareSnapshots(a: Snapshot, b: Snapshot): FileChange[] {
  const out: FileChange[] = [];
  const has = (s: Snapshot, p: string) => s.text.has(p) || s.other.has(p);
  for (const path of new Set([...a.text.keys(), ...a.other.keys(), ...b.text.keys(), ...b.other.keys()])) {
    const [before, after] = [a.text.get(path), b.text.get(path)];
    const kind = !has(a, path) ? 'created' : !has(b, path) ? 'deleted' : 'edited';
    if (kind === 'edited' && before === after && a.other.get(path) === b.other.get(path)) continue;
    out.push({ path, kind, ...(before !== undefined && { before }), ...(after !== undefined && { after }) });
  }
  return out.sort((x, y) => x.path.localeCompare(y.path));
}

interface Run {
  project: string;
  changes: FileChange[];
  /** Files SynTeX itself saved while the agent worked: their change isn't only the agent's */
  saved: Set<string>;
}

/** The latest runs, for undo (until SynTeX is closed; after that the files' History has the texts) */
const runs = new Map<string, Run>();
const MAX_RUNS = 30;
/** Projects an agent is working in now */
const working = new Map<string, { run: Run; stop: AbortController }>();

/** SynTeX saved a file: if an agent is working in the project, undo leaves that file alone. */
export const noteSave = (dir: string, path: string) => void working.get(dir)?.run.saved.add(path);

export function stopChat(dir: string) {
  working.get(dir)?.stop.abort();
}

async function chatChoice(input: ChatInput): Promise<AgentChoice> {
  const choice = agentChoice(input.agent, input.model, input.effort);
  if (!choice?.agent.chatArgs) throw new HttpError(400, `${choice?.agent.name ?? 'This agent'} can't be used here; start it in the terminal.`);
  if (!(await installedAgents()).has(choice.agent.id)) throw new HttpError(400, `${choice.agent.name} isn't installed on this computer (${choice.agent.site}).`);
  return choice;
}

/**
 * Sends a message to the agent in the project folder `dir`. `closed`: the page went away, which
 * stops the agent as stopChat() does.
 */
export async function* agentChat(dir: string, input: ChatInput, snapshot: () => Promise<Snapshot>, closed?: AbortSignal): AsyncGenerator<ChatEvent> {
  const message = chatMessage(input);
  const choice = await chatChoice(input);
  const { name } = choice.agent;
  if (input.session && !SESSION_RE.test(input.session)) throw new HttpError(400, 'Unknown conversation');
  if (working.has(dir)) throw new HttpError(409, 'An agent is already working on this project. Wait for it to finish or stop it.');

  const id = randomUUID();
  const run: Run = { project: dir, changes: [], saved: new Set() };
  const stop = new AbortController();
  working.set(dir, { run, stop });
  const onClosed = () => stop.abort();
  closed?.addEventListener('abort', onClosed);
  if (closed?.aborted) stop.abort();

  let before: Snapshot | null = null;
  let done = async () => {};
  /** Compares the files, keeps the earlier texts in History and makes the run undoable (once) */
  const collect = async () => {
    if (!before) return;
    const was = before;
    before = null;
    run.changes = compareSnapshots(was, await snapshot());
    // The author goes on writing while waiting for an answer: that isn't the agent's work
    if (input.answerOnly) run.changes = run.changes.filter((c) => !run.saved.has(c.path));
    for (const c of run.changes) {
      await (async () => {
        if (c.before !== undefined) await recordVersion(dir, c.path, c.before, 'agent');
        if (c.after !== undefined) await recordVersion(dir, c.path, c.after);
      })().catch(() => {}); // History is a safety net: undo still works without it
    }
    if (!run.changes.length) return;
    runs.set(id, run);
    for (const old of [...runs.keys()].slice(0, -MAX_RUNS)) runs.delete(old);
  };

  try {
    before = await snapshot();
    yield { t: 'run', id };
    const parser = new ChatParser(choice.agent.id);
    const toEvent = (e: Parsed): ChatEvent => (e.t === 'tool' && e.file ? { ...e, file: relativeTo(dir, e.file) } : e);
    let failed: Error | null = null;
    let said = false;
    try {
      const command = await commandPrompt(choice, message, dir);
      done = command.done;
      const out = agentProcess({
        name,
        args: agentChatArgs(choice, defaultShell(), input.session, undefined, !!input.answerOnly),
        env: agentEnv(choice, command.prompt),
        cwd: dir,
        timeoutMs: TIMEOUT_MS,
        signal: stop.signal,
      });
      for await (const chunk of out) {
        for (const e of parser.feed(chunk)) {
          said ||= e.t === 'delta';
          yield toEvent(e);
        }
      }
    } catch (e) {
      failed = e as Error;
    }
    for (const e of parser.end()) {
      said ||= e.t === 'delta';
      yield toEvent(e);
    }
    await collect();
    if (run.changes.length) yield { t: 'changes', files: run.changes };

    const result = parser.result;
    if (stop.signal.aborted) yield { t: 'done', stopped: true };
    else if (result && !result.ok) yield { t: 'error', message: `${name}: ${result.error}${signInHint(choice, result.error)}` };
    else if (!result && failed) yield { t: 'error', message: failed.message };
    else if (!said && !run.changes.length) {
      yield {
        t: 'error',
        message: result?.denied
          ? `${name} tried something that isn't allowed here (${input.answerOnly ? 'changing a file with "Only answer" on, or ' : ''}running a command) and stopped. Ask for a change to the files, or use it in the terminal.`
          : `${name} gave no answer. Try again.`,
      };
    } else yield { t: 'done' };
  } finally {
    stop.abort(); // the page closed while the agent was still running
    closed?.removeEventListener('abort', onClosed);
    await collect().catch(() => {});
    working.delete(dir);
    await done();
  }
}

const signInHint = (choice: AgentChoice, error: string) =>
  /log(ged)? ?in|sign(ed)? ?in|authenticat|credential/i.test(error)
    ? `\nSign in again: run \`${choice.agent.id === 'claude' ? 'claude auth login' : choice.agent.command}\` in the terminal, then send the request again.`
    : '';

/** "/home/me/paper/sections/a.tex" → "sections/a.tex" */
function relativeTo(dir: string, file: string): string {
  const norm = (p: string) => p.replace(/\\/g, '/');
  const [d, f] = [norm(dir).replace(/\/$/, '') + '/', norm(file)];
  return f.toLowerCase().startsWith(d.toLowerCase()) ? f.slice(d.length) : f;
}

/**
 * Puts the files back as they were before the run. A file that changed again since is left alone,
 * and so is one SynTeX saved meanwhile, or one that isn't text; those are returned as skipped.
 */
export async function undoChat(dir: string, id: string): Promise<{ undone: string[]; skipped: string[] }> {
  const run = runs.get(id);
  if (!run || run.project !== dir) throw new HttpError(404, "These changes can't be undone any more here; use the files' History.");
  if (working.has(dir)) throw new HttpError(409, 'An agent is working on this project. Wait for it to finish or stop it.');
  // Delete before async file I/O so concurrent undo requests can't race on the same run.
  runs.delete(id);
  const undone: string[] = [];
  const skipped: string[] = [];
  for (const c of run.changes) {
    const full = safeJoin(dir, c.path);
    const now = existsSync(full) ? await readTextFile(full).catch(() => null) : undefined;
    const text = c.kind === 'created' ? c.after !== undefined : c.kind === 'deleted' ? c.before !== undefined : c.before !== undefined && c.after !== undefined;
    if (!text || run.saved.has(c.path) || now !== c.after) {
      skipped.push(c.path);
      continue;
    }
    if (c.kind === 'created') await rm(full);
    else {
      writeTextFile(dir, c.path, c.before!);
      await recordVersion(dir, c.path, c.before!).catch(() => {});
    }
    undone.push(c.path);
  }
  return { undone, skipped };
}
