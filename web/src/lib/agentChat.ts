/**
 * Conversations with the coding agent from the AI assistant's "Change the project" tab, by project.
 * Kept outside the dialog, so the agent goes on working when the window is closed; they last until
 * SynTeX is reloaded.
 */
import { useSyncExternalStore } from 'react';
import { api, type AgentChatRequest, type FileChange } from '../api';

export interface AgentTurn {
  request: string;
  /** Words of the selection sent with it */
  about?: number;
  agentName: string;
  answer: string;
  /** What it's doing now, e.g. "Editing main.tex" */
  activity: string;
  status: 'running' | 'done' | 'stopped' | 'error';
  error?: string;
  /** The run's id, to undo its changes */
  run?: string;
  changes: FileChange[];
  /** After undoing: files left as they were because they changed again or aren't text */
  undone?: { skipped: string[] };
}

export interface AgentChat {
  turns: AgentTurn[];
  running: boolean;
  /** The conversation the next message continues, and the agent it's with */
  session?: { agent: string; id: string };
}

const EMPTY: AgentChat = { turns: [], running: false };
const chats = new Map<string, AgentChat>();
const listeners = new Set<() => void>();
const finishListeners = new Set<(project: string, turn: AgentTurn) => void>();

export const getChat = (project: string): AgentChat => chats.get(project) ?? EMPTY;

function set(project: string, chat: AgentChat) {
  chats.set(project, chat);
  listeners.forEach((f) => f());
}

const subscribe = (f: () => void) => {
  listeners.add(f);
  return () => void listeners.delete(f);
};

export const useAgentChat = (project: string | null): AgentChat => useSyncExternalStore(subscribe, () => (project ? getChat(project) : EMPTY));

/** Called when an agent has finished (or was stopped, or failed). */
export function onAgentFinished(f: (project: string, turn: AgentTurn) => void) {
  finishListeners.add(f);
  return () => void finishListeners.delete(f);
}

const VERBS: [RegExp, string][] = [
  [/edit|replace|write|create|notebook/i, 'Editing'],
  [/read|view/i, 'Reading'],
  [/grep|glob|search|find|list/i, 'Searching'],
];
export function activityText(tool: string, file?: string): string {
  const verb = VERBS.find(([re]) => re.test(tool))?.[1];
  if (!verb) return `Using ${tool}`;
  return verb === 'Searching' ? 'Searching the project' : `${verb} ${file ?? 'a file'}`;
}

type Request = Omit<AgentChatRequest, 'session' | 'undone'>;

export async function sendToAgent(project: string, agentName: string, body: Request, about?: number): Promise<void> {
  const start = getChat(project);
  if (start.running) return;
  let turn: AgentTurn = { request: body.message, about, agentName, answer: '', activity: '', status: 'running', changes: [] };
  let session = start.session?.agent === body.agent ? start.session : undefined;
  const update = (change: Partial<AgentTurn>) => {
    turn = { ...turn, ...change };
    set(project, { turns: [...start.turns, turn], running: turn.status === 'running', session });
  };
  update({});
  try {
    for await (const ev of api.agentChat(project, { ...body, session: session?.id, undone: !!start.turns.at(-1)?.undone })) {
      if (ev.t === 'run') update({ run: ev.id });
      else if (ev.t === 'session') session = { agent: body.agent, id: ev.id };
      else if (ev.t === 'delta') update({ answer: turn.answer + ev.text, activity: '' });
      else if (ev.t === 'tool') update({ activity: activityText(ev.name, ev.file) });
      else if (ev.t === 'changes') update({ changes: ev.files });
      else if (ev.t === 'done') update({ status: ev.stopped ? 'stopped' : 'done', activity: '' });
      else update({ status: 'error', error: ev.message, activity: '' });
    }
    if (turn.status === 'running') throw new Error('The connection to SynTeX was lost, so the agent was stopped. Changes it made are in the files.');
  } catch (e) {
    update({ status: 'error', error: (e as Error).message, activity: '' });
  }
  finishListeners.forEach((f) => f(project, turn));
}

export async function undoAgent(project: string, run: string): Promise<void> {
  const r = await api.agentUndo(project, run);
  const chat = getChat(project);
  set(project, { ...chat, turns: chat.turns.map((t) => (t.run === run ? { ...t, undone: { skipped: r.skipped } } : t)) });
}

export function clearAgentChat(project: string) {
  if (!getChat(project).running) set(project, EMPTY);
}
