// Coding agents that run in the built-in terminal (Claude Code, Antigravity, Gemini CLI, Codex):
// which are installed, which models and effort levels each takes, and the shell command that
// starts one with the compile problems as its first message.
//
// The prompt, model and effort reach the command through environment variables, never through
// the command text, so nothing in them (quotes, $, backticks from an error message) runs as code.
import { execFile, spawnSync } from 'node:child_process';
import { platform } from 'node:os';
import { defaultShell } from './terminal.ts';

export type AgentId = 'claude' | 'agy' | 'gemini' | 'codex';

export interface AgentModel {
  id: string;
  label: string;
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
  /** Effort levels the agent accepts; empty when it has no such setting */
  efforts: string[];
  /** Arguments for a model and an effort, with {model} / {effort} where the values go */
  modelArgs: string[];
  effortArgs: string[];
  /** Arguments before the prompt so the agent stays interactive after answering it */
  promptArgs: string[];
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
  },
  {
    id: 'agy',
    name: 'Antigravity',
    short: 'Antigravity',
    command: 'agy',
    site: 'antigravity.google',
    models: [],
    listModels: ['models'],
    efforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
    modelArgs: ['--model', '{model}'],
    effortArgs: ['--effort', '{effort}'],
    promptArgs: ['-i'],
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
  return {
    agent,
    model: isModelName(model) ? model : undefined,
    effort: typeof effort === 'string' && agent.efforts.includes(effort) ? effort : undefined,
  };
}

/** Environment variables the command reads: the prompt, and the model and effort if chosen. */
export function agentEnv(choice: AgentChoice, prompt: string): Record<string, string> {
  return {
    SYNTEX_AGENT_PROMPT: prompt,
    ...(choice.model && { SYNTEX_AGENT_MODEL: choice.model }),
    ...(choice.effort && { SYNTEX_AGENT_EFFORT: choice.effort }),
  };
}

/**
 * Shell arguments that run the agent with the prompt in $SYNTEX_AGENT_PROMPT, then leave an
 * ordinary shell. Values go in as variable references inside double quotes, which the shell
 * expands without running anything in them.
 */
export function agentShellArgs(choice: AgentChoice, shell: { file: string; args: string[] }, os = platform()): string[] {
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
    ...agent.promptArgs,
  ].map(arg);
  if (win) return [...shell.args, '-NoExit', '-Command', `& ${parts.join(' ')} $env:SYNTEX_AGENT_PROMPT`];
  const self = `'${shell.file.replace(/'/g, `'\\''`)}'`;
  return ['-l', '-c', `${parts.join(' ')} "$SYNTEX_AGENT_PROMPT"; exec ${self} -l`];
}

let installed: { at: number; ids: Set<AgentId> } | null = null;

/** The agents whose command is on the PATH of the user's login shell (checked once a minute). */
export function installedAgents(): Set<AgentId> {
  if (installed && Date.now() - installed.at < 60_000) return installed.ids;
  const ids = new Set<AgentId>();
  if (platform() === 'win32') {
    for (const a of AGENTS) {
      const r = spawnSync('where', [a.command], { timeout: 5000, windowsHide: true });
      if (r.status === 0 && String(r.stdout).trim()) ids.add(a.id);
    }
  } else {
    const shell = defaultShell();
    const names = AGENTS.map((a) => a.command).join(' ');
    const r = spawnSync(shell.file, ['-l', '-c', `for c in ${names}; do command -v "$c" >/dev/null 2>&1 && echo "$c"; done`], {
      timeout: 5000,
    });
    const found = new Set(String(r.stdout ?? '').split(/\s+/));
    for (const a of AGENTS) if (found.has(a.command)) ids.add(a.id);
  }
  installed = { at: Date.now(), ids };
  return ids;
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
  const models = parseModelList(out);
  if (models.length) modelCache.set(agent.id, { at: Date.now(), models });
  return models.length ? models : agent.models;
}

/** What the interface needs to offer the agents. */
export const agentList = () => {
  const have = installedAgents();
  return AGENTS.map((a) => ({
    id: a.id,
    name: a.name,
    short: a.short,
    site: a.site,
    installed: have.has(a.id),
    efforts: a.efforts,
    models: a.models,
    listsModels: !!a.listModels,
  }));
};
