/**
 * The AI assistant's conversations, by project. One conversation holds everything: messages to the
 * coding agent, questions answered by an API model (without an agent), and quick edits of a passage.
 * Kept outside the dialog, so work goes on when the window is closed; they last until SynTeX is
 * reloaded.
 */
import { useSyncExternalStore } from 'react';
import type { PdfPassage } from '../../../shared/pdfPassage.ts';
import { api, type AgentChatRequest, type FileChange, type RewriteAction } from '../api';
import type { TextSelection } from '../components/Editor';

interface BaseTurn {
  id: number;
  request: string;
  /** Words of the selection sent with it */
  about?: number;
  /** The passage of the PDF it's about */
  pdf?: PdfPassage;
  /** The answer so far; for a quick edit, the new text */
  answer: string;
  status: 'running' | 'done' | 'stopped' | 'error';
  error?: string;
}

/** A message to the coding agent */
export interface AgentTurn extends BaseTurn {
  kind: 'agent';
  agentName: string;
  /** What it's doing now, e.g. "Editing main.tex" */
  activity: string;
  /** The run's id, to undo its changes */
  run?: string;
  changes: FileChange[];
  /** After undoing: files left as they were because they changed again or aren't text */
  undone?: { skipped: string[] };
}

/** A question answered from the project's files, without an agent */
export interface AskTurn extends BaseTurn {
  kind: 'ask';
  /** Project files the AI was given, and those it knows by name only */
  included: string[];
  omitted: string[];
}

/** A quick edit of a passage: the new text is only a suggestion until the author accepts it */
export interface RewriteTurn extends BaseTurn {
  kind: 'rewrite';
  action: RewriteAction;
  selection: TextSelection;
  warnings: string[];
  included: string[];
  omitted: string[];
  /** The AI's reason when it says the task can't be done */
  cannot?: string;
  /** The author replaced the passage with it */
  applied?: boolean;
}

export type AssistTurn = AgentTurn | AskTurn | RewriteTurn;

export interface AssistChat {
  turns: AssistTurn[];
  /** The agent's conversation that the next message continues, and the turns it has seen */
  session?: { agent: string; id: string; known: number[] };
}

const EMPTY: AssistChat = { turns: [] };
const chats = new Map<string, AssistChat>();
/** What stops a running turn (AbortController for every stream, including agent fallback) */
const aborts = new Map<number, AbortController>();
const undoing = new Set<number>();
const listeners = new Set<() => void>();
const finishListeners = new Set<(project: string, turn: AssistTurn) => void>();
let lastId = 0;

const getChat = (project: string): AssistChat => chats.get(project) ?? EMPTY;

function set(project: string, change: Partial<AssistChat>) {
  chats.set(project, { ...getChat(project), ...change });
  listeners.forEach((f) => f());
}

function patch<T extends AssistTurn>(project: string, id: number, change: Partial<T>) {
  set(project, { turns: getChat(project).turns.map((t) => (t.id === id ? ({ ...t, ...change } as AssistTurn) : t)) });
}

/** Adds a turn; the returned function changes it and `get` reads it. */
function add<T extends AssistTurn>(project: string, turn: T) {
  set(project, { turns: [...getChat(project).turns, turn] });
  return {
    get: () => getChat(project).turns.find((t) => t.id === turn.id) as T,
    update: (change: Partial<T>) => patch<T>(project, turn.id, change),
  };
}

const subscribe = (f: () => void) => {
  listeners.add(f);
  return () => void listeners.delete(f);
};

export const useAssistChat = (project: string | null): AssistChat => useSyncExternalStore(subscribe, () => (project ? getChat(project) : EMPTY));

/** Lightweight boolean selector so App doesn't re-render on every streamed token delta. */
export const useAssistRunning = (project: string | null): boolean =>
  useSyncExternalStore(subscribe, () => !!project && isRunning(getChat(project)));

/** Something is being worked on */
export const isRunning = (chat: AssistChat) => chat.turns.some((t) => t.status === 'running');

export const isUndoing = (id: number) => undoing.has(id);

/** The message being answered; quick edits can be asked for meanwhile */
export const runningMessage = (chat: AssistChat) => chat.turns.find((t) => t.kind !== 'rewrite' && t.status === 'running');

/** Called when a turn has ended (or was stopped, or failed). */
export function onAssistFinished(f: (project: string, turn: AssistTurn) => void) {
  finishListeners.add(f);
  return () => void finishListeners.delete(f);
}

function finished(project: string, id: number) {
  aborts.delete(id);
  const turn = getChat(project).turns.find((t) => t.id === id);
  if (turn) finishListeners.forEach((f) => f(project, turn));
}

/** A turn as a question and an answer, for an AI that wasn't there; null: nothing to tell. */
function asHistory(t: AssistTurn): { question: string; answer: string } | null {
  if (t.status === 'running') return null;
  if (t.kind === 'rewrite') {
    if (!t.cannot && t.status !== 'done') return null;
    return {
      question: `${t.request} (only this passage)\n"${t.selection.text}"`,
      answer: t.cannot ?? `${t.answer}\n(${t.applied ? 'The author replaced the passage with this.' : 'Only suggested: the author has not put it in the file.'})`,
    };
  }
  const notes: string[] = [];
  if (t.kind === 'agent' && t.changes.length) {
    notes.push(`(Files changed: ${t.changes.map((c) => c.path).join(', ')}${t.undone ? '; the author undid this' : ''}.)`);
  }
  const answer = [t.answer, ...notes].filter(Boolean).join('\n');
  const about = t.pdf ? `\n(about this text on page ${t.pdf.page} of the PDF: "${t.pdf.text.slice(0, 1500)}")` : '';
  return answer ? { question: t.request + about, answer } : null;
}

const historyOf = (turns: AssistTurn[]) => turns.map(asHistory).filter((h) => h !== null);

const VERBS: [RegExp, string][] = [
  [/edit|replace|write|create|notebook/i, 'Editing'],
  [/read|view/i, 'Reading'],
  [/grep|glob|search|find|list/i, 'Searching'],
];
function activityText(tool: string, file?: string): string {
  const verb = VERBS.find(([re]) => re.test(tool))?.[1];
  if (!verb) return `Using ${tool}`;
  return verb === 'Searching' ? 'Searching the project' : `${verb} ${file ?? 'a file'}`;
}

type AgentRequest = Omit<AgentChatRequest, 'session' | 'undone' | 'earlier'>;

/** Sends a message to the coding agent, which answers and may change the project's files. */
export async function sendToAgent(project: string, agentName: string, body: AgentRequest, about?: number): Promise<void> {
  const before = getChat(project);
  if (runningMessage(before)) return;
  const session = before.session?.agent === body.agent ? before.session : undefined;
  const known = new Set(session?.known);
  // Quick edits, and what another agent answered, are in the window but not in the agent's conversation
  const missing = before.turns.filter((t) => !known.has(t.id) && asHistory(t));
  const undone = !!before.turns.filter((t) => t.kind === 'agent' && known.has(t.id) && t.changes.length).map((t) => (t as AgentTurn).undone).at(-1);
  const id = ++lastId;
  const ctrl = new AbortController();
  aborts.set(id, ctrl);
  const { get, update } = add<AgentTurn>(project, { kind: 'agent', id, request: body.message, about, pdf: body.pdf, agentName, answer: '', activity: '', status: 'running', changes: [] });
  try {
    for await (const ev of api.agentChat(project, { ...body, session: session?.id, undone, earlier: historyOf(missing) }, ctrl.signal)) {
      if (ev.t === 'run') update({ run: ev.id });
      else if (ev.t === 'session') set(project, { session: { agent: body.agent, id: ev.id, known: [...known, ...missing.map((t) => t.id), id] } });
      else if (ev.t === 'delta') update({ answer: get().answer + ev.text, activity: '' });
      else if (ev.t === 'tool') update({ activity: activityText(ev.name, ev.file) });
      else if (ev.t === 'changes') update({ changes: ev.files });
      else if (ev.t === 'done') update({ status: ev.stopped ? 'stopped' : 'done', activity: '' });
      else update({ status: 'error', error: ev.message, activity: '' });
    }
    if (get().status === 'running') {
      if (ctrl.signal.aborted) update({ status: 'stopped', activity: '' });
      else throw new Error('The connection to SynTeX was lost, so the agent was stopped. Changes it made are in the files.');
    }
  } catch (e) {
    update(ctrl.signal.aborted ? { status: 'stopped', activity: '' } : { status: 'error', error: (e as Error).message, activity: '' });
  }
  finished(project, id);
}

/** Asks about the project without an agent: the AI is given the files and changes nothing. */
export async function askProject(project: string, question: string, file?: string, selection?: { text: string; words: number }, pdf?: PdfPassage): Promise<void> {
  const before = getChat(project);
  if (runningMessage(before)) return;
  const id = ++lastId;
  const ctrl = new AbortController();
  aborts.set(id, ctrl);
  const { get, update } = add<AskTurn>(project, { kind: 'ask', id, request: question, about: selection?.words, pdf, answer: '', status: 'running', included: [], omitted: [] });
  try {
    for await (const ev of api.aiAsk({ project, file, question, history: historyOf(before.turns), selection: selection?.text, pdf }, ctrl.signal)) {
      if (ev.t === 'context') update({ included: ev.included, omitted: ev.omitted });
      else if (ev.t === 'delta') update({ answer: get().answer + ev.text });
      else if (ev.t === 'done') update({ status: 'done' });
      else throw new Error(ev.message);
    }
    if (get().status === 'running') throw new Error('The connection was lost before the answer was complete.');
    if (!get().answer.trim()) throw new Error('The AI gave no answer. Try again.');
  } catch (e) {
    update(ctrl.signal.aborted ? { status: 'stopped' } : { status: 'error', error: (e as Error).message });
  }
  finished(project, id);
}

/** Rewrites a passage; the author then accepts the new text or not. A new one replaces one still running. */
export async function rewriteText(project: string, action: RewriteAction, request: string, selection: TextSelection): Promise<void> {
  for (const t of getChat(project).turns) if (t.kind === 'rewrite' && t.status === 'running') stopTurn(project, t);
  const id = ++lastId;
  const ctrl = new AbortController();
  aborts.set(id, ctrl);
  const { get, update } = add<RewriteTurn>(project, {
    kind: 'rewrite',
    id,
    request,
    about: wordCount(selection.text),
    action,
    selection,
    answer: '',
    status: 'running',
    warnings: [],
    included: [],
    omitted: [],
  });
  const file = selection.docId.startsWith(`${project}/`) ? selection.docId.slice(project.length + 1) : undefined;
  const { text, before, after } = selection;
  try {
    for await (const ev of api.aiRewrite({ text, action, instruction: action === 'custom' ? request : undefined, before, after, project, file }, ctrl.signal)) {
      if (ev.t === 'delta') update({ answer: get().answer + ev.text });
      else if (ev.t === 'context') update({ included: ev.included, omitted: ev.omitted });
      else if (ev.t === 'done') update({ answer: ev.text, warnings: ev.warnings, status: 'done' });
      else if (ev.t === 'cannot') update({ answer: '', cannot: ev.message, status: 'done' });
      else throw new Error(ev.message);
    }
    if (get().status === 'running') throw new Error('The connection was lost before the text was complete.');
  } catch (e) {
    update(ctrl.signal.aborted ? { status: 'stopped' } : { status: 'error', error: (e as Error).message });
  }
  finished(project, id);
}

export const markApplied = (project: string, id: number) => patch<RewriteTurn>(project, id, { applied: true });

export function stopTurn(project: string, turn: AssistTurn): Promise<unknown> {
  if (turn.kind === 'agent') {
    const ctrl = aborts.get(turn.id);
    return api.agentStop(project).catch(() => {
      ctrl?.abort();
    });
  }
  aborts.get(turn.id)?.abort();
  return Promise.resolve();
}

export async function undoAgent(project: string, turn: AgentTurn): Promise<void> {
  if (!turn.run || undoing.has(turn.id)) return;
  undoing.add(turn.id);
  listeners.forEach((f) => f());
  try {
    const r = await api.agentUndo(project, turn.run);
    patch<AgentTurn>(project, turn.id, { undone: { skipped: r.skipped } });
  } finally {
    undoing.delete(turn.id);
    listeners.forEach((f) => f());
  }
}

export function clearChat(project: string) {
  if (!isRunning(getChat(project))) {
    chats.delete(project);
    listeners.forEach((f) => f());
  }
}

export function dropChat(project: string) {
  if (chats.delete(project)) listeners.forEach((f) => f());
}

export function renameChat(from: string, to: string) {
  const existing = chats.get(from);
  if (!existing) return;
  chats.delete(from);
  chats.set(to, existing);
  listeners.forEach((f) => f());
}

export const wordCount = (s: string) => s.split(/\s+/).filter(Boolean).length;
