// Coding agents that run in the built-in terminal (Claude Code, Antigravity, Gemini CLI, Codex):
// which are installed, which models and effort levels each takes, and the shell command that
// starts one with the compile problems as its first message.
//
// The prompt, model and effort reach the command through environment variables, never through
// the command text, so nothing in them (quotes, $, backticks from an error message) runs as code.
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { platform } from 'node:os';
import { join, win32 } from 'node:path';
import { defaultShell } from './terminal.ts';

export type AgentId = 'claude' | 'agy' | 'gemini' | 'codex';

export interface AgentModel {
  id: string;
  label: string;
  /** The effort levels this model takes, when the agent lists them per model */
  efforts?: string[];
}

interface AgentDef {
  id: AgentId;
  name: string;
  /** Short name for the per-problem button */
  short: string;
  command: string;
  /** Where to get it, shown when it isn't installed */
  site: string;
  /** Suggested models; the agent's own default is always available too */
  models: AgentModel[];
  /** Arguments that print the agent's models, one `id<TAB>label` per line */
  listModels?: string[];
  /**
   * Its model names can end in an effort level (Antigravity: `claude-opus-5-5-high`). Such a
   * name with a different --effort makes agy quietly fall back to its default model, so the
   * list is shown as models (`claude-opus-5-5`) with their levels, and a name that already
   * ends in a level gets no --effort.
   */
  levelInName?: boolean;
  /** Effort levels the agent accepts; empty when it has no such setting */
  efforts: string[];
  /** Arguments for a model and an effort, with {model} / {effort} where the values go */
  modelArgs: string[];
  effortArgs: string[];
  /** Arguments before the prompt so the agent stays interactive after answering it */
  promptArgs: string[];
  /** Print mode (answer once and exit, for the AI options): a subcommand right after the command … */
  printCommand?: string[];
  /** … and arguments right before the prompt */
  printArgs: string[];
  /**
   * Arguments right before the message when the agent works on the project from the AI assistant
   * (ai/agentChat.ts): JSON lines, file edits allowed, commands not. Only for agents whose output
   * SynTeX reads; the others work in the terminal.
   */
  chatArgs?: string[];
  /** The same for a message that is only to be answered: the agent can read the files, not change them */
  answerArgs?: string[];
  /** … and before those, to continue a conversation, followed by its id */
  resumeArg?: string;
}

export const AGENTS: AgentDef[] = [
  {
    id: 'claude',
    name: 'Claude Code',
    short: 'Claude',
    command: 'claude',
    site: 'claude.com/claude-code',
    models: [
      { id: 'opus', label: 'Opus (latest)' },
      { id: 'fable', label: 'Fable (latest)' },
      { id: 'sonnet', label: 'Sonnet (latest)' },
      { id: 'haiku', label: 'Haiku (latest)' },
    ],
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    modelArgs: ['--model', '{model}'],
    effortArgs: ['--effort', '{effort}'],
    promptArgs: [],
    // Reading is all it needs (a long request comes as a file), whatever a text it's given may say
    printArgs: ['--tools', '"Read"', '--strict-mcp-config', '--output-format', 'text', '--no-session-persistence', '-p'],
    chatArgs: ['--permission-mode', 'acceptEdits', '--disallowedTools', '"Bash,PowerShell"', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '-p'],
    // Only the tools that read exist then, so nothing in the user's own settings can allow an edit
    answerArgs: ['--tools', '"Read,Grep,Glob"', '--strict-mcp-config', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '-p'],
    resumeArg: '--resume',
  },
  {
    id: 'agy',
    name: 'Antigravity',
    short: 'Antigravity',
    command: 'agy',
    site: 'antigravity.google',
    models: [],
    listModels: ['models'],
    levelInName: true,
    efforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
    modelArgs: ['--model', '{model}'],
    effortArgs: ['--effort', '{effort}'],
    promptArgs: ['-i'],
    printArgs: ['--output-format', 'text', '--disable-slash-commands', '-p'],
    chatArgs: ['--mode', 'accept-edits', '--disable-slash-commands', '--output-format', 'stream-json', '-p'],
    // Its usual mode asks before every edit, and in print mode there is nobody to allow one
    // (--mode plan has no effect with slash commands off)
    answerArgs: ['--disable-slash-commands', '--output-format', 'stream-json', '-p'],
    resumeArg: '--conversation',
  },
  {
    id: 'gemini',
    name: 'Gemini CLI',
    short: 'Gemini',
    command: 'gemini',
    site: 'github.com/google-gemini/gemini-cli',
    models: [],
    efforts: [],
    modelArgs: ['-m', '{model}'],
    effortArgs: [],
    promptArgs: ['-i'],
    printArgs: ['-p'],
  },
  {
    id: 'codex',
    name: 'Codex CLI',
    short: 'Codex',
    command: 'codex',
    site: 'github.com/openai/codex',
    models: [],
    efforts: ['minimal', 'low', 'medium', 'high', 'xhigh'],
    modelArgs: ['-m', '{model}'],
    effortArgs: ['-c', 'model_reasoning_effort={effort}'],
    promptArgs: [],
    printCommand: ['exec', '--skip-git-repo-check'],
    printArgs: [],
  },
];

export const findAgent = (id: unknown) => AGENTS.find((a) => a.id === id);

/** Model names are short identifiers like `opus`, `claude-opus-5-5` or `gpt-5.2-codex`. */
export const isModelName = (s: unknown): s is string => typeof s === 'string' && /^[\w.:@/[\]-]{1,100}$/.test(s);

export interface AgentChoice {
  agent: AgentDef;
  model?: string;
  effort?: string;
}

/** Accepts only a known agent, a model name and one of that agent's effort levels. */
export function agentChoice(id: unknown, model: unknown, effort: unknown): AgentChoice | null {
  const agent = findAgent(id);
  if (!agent) return null;
  const m = isModelName(model) ? model : undefined;
  const levelled = agent.levelInName && m && splitLevel(m, agent.efforts).level;
  return {
    agent,
    model: m,
    effort: !levelled && typeof effort === 'string' && agent.efforts.includes(effort) ? effort : undefined,
  };
}

/** `claude-opus-5-5-high` → model `claude-opus-5-5`, level `high`; names without a level stay whole. */
export function splitLevel(id: string, levels: string[]): { base: string; level?: string } {
  const i = id.lastIndexOf('-');
  const level = id.slice(i + 1);
  return i > 0 && levels.includes(level) ? { base: id.slice(0, i), level } : { base: id };
}

/** One entry per model, with the levels the agent listed for it (in the agent's order). */
export function groupByLevel(models: AgentModel[], levels: string[]): AgentModel[] {
  const out = new Map<string, AgentModel>();
  for (const m of models) {
    const { base, level } = splitLevel(m.id, levels);
    const entry = out.get(base) ?? { id: base, label: m.label.replace(/\s*\((none|low|medium|high|xhigh|max)\)$/i, ''), efforts: [] };
    if (level && !entry.efforts!.includes(level)) entry.efforts!.push(level);
    out.set(base, entry);
  }
  for (const e of out.values()) e.efforts!.sort((a, b) => levels.indexOf(a) - levels.indexOf(b));
  return [...out.values()];
}

/** Environment variables the command reads: the prompt, and the model and effort if chosen. */
export function agentEnv(choice: AgentChoice, prompt?: string): Record<string, string> {
  return {
    ...(prompt !== undefined && { SYNTEX_AGENT_PROMPT: prompt }),
    ...(choice.model && { SYNTEX_AGENT_MODEL: choice.model }),
    ...(choice.effort && { SYNTEX_AGENT_EFFORT: choice.effort }),
  };
}

/**
 * PowerShell: runs the agent (`parts`, starting with its command) with $env:SYNTEX_AGENT_PROMPT as
 * its last argument, unchanged. Windows PowerShell 5.1 (and pwsh in "Legacy" mode) puts a program's
 * arguments on its command line without escaping double quotes, so "say "hi"" reached the agent as
 * `say hi`. For a program (an .exe) the prompt is escaped for its command line here, in Legacy mode
 * on every version; a PowerShell script (an npm install's .ps1) gets it as it is. In a script block,
 * so the setting and variables don't stay in the user's shell; `exit`: end PowerShell with the
 * agent's exit code (a script block's own result would hide it).
 */
function psRunWithPrompt(command: string, parts: string[], exit = false): string {
  return String.raw`& { $p = $env:SYNTEX_AGENT_PROMPT; $c = Get-Command ${command} -ErrorAction Ignore | Select-Object -First 1; if ($c.CommandType -eq 'Application' -and $c.Path -notmatch '\.(cmd|bat)$') { $PSNativeCommandArgumentPassing = 'Legacy'; $p = $p -replace '(\\*)"', '$1$1\"' -replace '(\\+)\z', '$1$1' }; & ${parts.join(' ')} $p }` + (exit ? '; exit $LASTEXITCODE' : '');
}

/**
 * Shell arguments that run the agent with the prompt in $SYNTEX_AGENT_PROMPT, then leave an
 * ordinary shell. Values go in as variable references inside double quotes, which the shell
 * expands without running anything in them.
 */
export function agentShellArgs(choice: AgentChoice, shell: { file: string; args: string[] }, os = platform(), withPrompt = true): string[] {
  const win = os === 'win32';
  const v = (name: string) => (win ? `$env:SYNTEX_AGENT_${name}` : `$SYNTEX_AGENT_${name}`);
  const arg = (a: string) => {
    if (!a.includes('{')) return a;
    return `"${a.replace('{model}', v('MODEL')).replace('{effort}', v('EFFORT'))}"`;
  };
  const { agent } = choice;
  const parts = [
    agent.command,
    ...(choice.model ? agent.modelArgs : []),
    ...(choice.effort ? agent.effortArgs : []),
    ...(withPrompt ? agent.promptArgs : []),
  ].map(arg);
  if (win) return [...shell.args, '-NoExit', '-Command', withPrompt ? psRunWithPrompt(agent.command, parts) : `& ${parts.join(' ')}`];
  const self = `'${shell.file.replace(/'/g, `'\\''`)}'`;
  return ['-l', '-c', `${parts.join(' ')}${withPrompt ? ' "$SYNTEX_AGENT_PROMPT"' : ''}; exec ${self} -l`];
}

/**
 * Shell arguments that run the agent once in print mode with the prompt in $SYNTEX_AGENT_PROMPT:
 * it answers on standard output and exits (the AI options' "via an agent").
 */
export function agentPrintArgs(choice: AgentChoice, shell: { file: string; args: string[] }, os = platform()): string[] {
  const { agent } = choice;
  return runOnceArgs(choice, shell, os, agent.printCommand ?? [], agent.printArgs);
}

/** The same for a message from the AI assistant; `session`: the conversation to continue (letters, digits, - and _); `answerOnly`: without changing files. */
export function agentChatArgs(choice: AgentChoice, shell: { file: string; args: string[] }, session?: string, os = platform(), answerOnly = false): string[] {
  const { agent } = choice;
  if (session && !/^[\w-]+$/.test(session)) throw new Error('Invalid conversation id');
  const args = runOnceArgs(choice, shell, os, [], [...(session ? [agent.resumeArg!, session] : []), ...(answerOnly ? agent.answerArgs! : agent.chatArgs!)]);
  // PowerShell reads a program's output in the console's code page: names with ş or é would break
  if (os === 'win32') args[args.length - 1] = `try { [Console]::OutputEncoding = New-Object Text.UTF8Encoding $false } catch {}; ${args.at(-1)}`;
  return args;
}

function runOnceArgs(choice: AgentChoice, shell: { file: string; args: string[] }, os: NodeJS.Platform, command: string[], last: string[]): string[] {
  const win = os === 'win32';
  const v = (name: string) => (win ? `$env:SYNTEX_AGENT_${name}` : `$SYNTEX_AGENT_${name}`);
  const arg = (a: string) => (a.includes('{') ? `"${a.replace('{model}', v('MODEL')).replace('{effort}', v('EFFORT'))}"` : a);
  const { agent } = choice;
  const parts = [
    agent.command,
    ...command,
    ...(choice.model ? agent.modelArgs : []),
    ...(choice.effort ? agent.effortArgs : []),
    ...last,
  ].map(arg);
  if (win) return [...shell.args, '-NonInteractive', '-Command', psRunWithPrompt(agent.command, parts, true)];
  return ['-l', '-c', `${parts.join(' ')} "$SYNTEX_AGENT_PROMPT"`];
}

/** Each installed agent's program: its path on Windows, its command elsewhere */
let installed: { at: number; programs: Promise<Map<AgentId, string>> } | null = null;

/** Looks for the agents' commands on the PATH of the user's login shell (once a minute, without holding up other requests). */
function programs(): Promise<Map<AgentId, string>> {
  if (!installed || Date.now() - installed.at >= 60_000) installed = { at: Date.now(), programs: findPrograms() };
  return installed.programs;
}

const isFish = (file: string) => /(?:^|[/\\])fish$/i.test(file);
const isCsh = (file: string) => /(?:^|[/\\])t?csh$/i.test(file);

async function findPrograms(): Promise<Map<AgentId, string>> {
  const win = platform() === 'win32';
  const commands = AGENTS.map((a) => a.command);
  let file: string;
  let args: string[];
  if (win) {
    file = 'where';
    args = commands;
  } else {
    const sh = defaultShell().file;
    if (isFish(sh)) {
      file = sh;
      args = ['-l', '-c', `for c in ${commands.join(' ')}; type -q $c; and echo $c; end`];
    } else if (isCsh(sh)) {
      file = '/bin/sh';
      args = ['-l', '-c', `for c in ${commands.join(' ')}; do command -v "$c" >/dev/null 2>&1 && echo "$c"; done`];
    } else {
      file = sh;
      args = ['-l', '-c', `for c in ${commands.join(' ')}; do command -v "$c" >/dev/null 2>&1 && echo "$c"; done`];
    }
  }
  // `where` fails when any of them is missing, but prints the ones it found
  const out = await new Promise<string>((resolve) => execFile(file, args, { timeout: 8000, windowsHide: true }, (_, stdout) => resolve(String(stdout ?? ''))));
  return programsFrom(out, win);
}

/** The first program found for each agent, from the lines `where` (or the shell) printed. */
export function programsFrom(out: string, win: boolean): Map<AgentId, string> {
  const lines = out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const found = new Map<AgentId, string>();
  for (const a of AGENTS) {
    const line = lines.find((l) => (win ? win32.parse(l).name.toLowerCase() : l) === a.command);
    if (line) found.set(a.id, line);
  }
  return found;
}

/** The agents installed on this computer. */
export async function installedAgents(): Promise<Set<AgentId>> {
  return new Set((await programs()).keys());
}

/**
 * Whether a prompt fits on the command line that starts `program`. Windows takes 32,767 characters
 * for the whole line (8,191 when the command is a .cmd script, as npm installs may be), and quotes
 * and the backslashes before them count twice there; Linux takes 128 KiB for one argument.
 */
export function fitsCommandLine(prompt: string, program: string, os = platform()): boolean {
  if (os !== 'win32') return Buffer.byteLength(prompt) <= 100_000;
  const escaped = prompt.length + (prompt.match(/["\\]/g)?.length ?? 0);
  return escaped <= (/\.exe$/i.test(program) ? 28_000 : 6_000);
}

export const promptFits = async (choice: AgentChoice, prompt: string) =>
  fitsCommandLine(prompt, (await programs()).get(choice.agent.id) ?? '');

/**
 * The prompt to start an agent with in the project folder `dir`: the prompt itself, or when it's too
 * long for the command line, a short one that points to a file with it. `done` removes that file.
 */
export async function commandPrompt(choice: AgentChoice, prompt: string, dir: string): Promise<{ prompt: string; done: () => Promise<void> }> {
  if (await promptFits(choice, prompt)) return { prompt, done: async () => {} };
  const name = `${randomUUID()}.md`;
  const folder = join(dir, '.syntex', 'agent');
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, name), prompt, 'utf8');
  return {
    prompt: `The message for you is too long for the command line, so it is in the file .syntex/agent/${name} in the current folder. Read that whole file first, then do what the request in it asks, following its guidelines. Leave the file itself and the rest of .syntex/ alone, and don't mention the file in your reply.`,
    done: () => rm(join(folder, name), { force: true }).catch(() => {}),
  };
}

/** Reads `id<TAB>label` lines; other lines (progress messages) are skipped. */
export function parseModelList(out: string): AgentModel[] {
  const models: AgentModel[] = [];
  for (const line of out.split(/\r?\n/)) {
    const [id, label] = line.split('\t');
    if (label !== undefined && isModelName(id.trim())) models.push({ id: id.trim(), label: label.trim() || id.trim() });
  }
  return models;
}

const modelCache = new Map<AgentId, { at: number; models: AgentModel[] }>();

/** The agent's models: its own list when it can print one (cached for 10 minutes), else the suggestions. */
export async function agentModels(agent: AgentDef): Promise<AgentModel[]> {
  if (!agent.listModels) return agent.models;
  const cached = modelCache.get(agent.id);
  if (cached && Date.now() - cached.at < 10 * 60_000) return cached.models;
  const shell = defaultShell();
  const out = await new Promise<string>((resolve) => {
    const done = (_: unknown, stdout: string) => resolve(String(stdout ?? ''));
    if (platform() === 'win32') execFile(agent.command, agent.listModels!, { timeout: 20_000, windowsHide: true, shell: true }, done);
    else execFile(shell.file, ['-l', '-c', `${agent.command} ${agent.listModels!.join(' ')}`], { timeout: 20_000 }, done);
  });
  const listed = parseModelList(out);
  const models = agent.levelInName ? groupByLevel(listed, agent.efforts) : listed;
  if (models.length) modelCache.set(agent.id, { at: Date.now(), models });
  return models.length ? models : agent.models;
}

/** What the interface needs to offer the agents. */
export const agentList = async () => {
  const have = await installedAgents();
  return AGENTS.map((a) => ({
    id: a.id,
    name: a.name,
    short: a.short,
    site: a.site,
    installed: have.has(a.id),
    efforts: a.efforts,
    models: a.models,
    listsModels: !!a.listModels,
    levelInName: !!a.levelInName,
    /** Can work on the project from the AI assistant, without the terminal */
    chat: !!a.chatArgs,
  }));
};
