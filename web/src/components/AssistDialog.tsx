import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, type AgentInfo, type AiStatus, type FileChange, type RewriteAction } from '../api';
import {
  askProject,
  clearChat,
  isRunning,
  isUndoing,
  markApplied,
  rewriteText,
  runningMessage,
  sendToAgent,
  stopTurn,
  undoAgent,
  useAssistChat,
  wordCount,
  type AgentTurn,
  type AssistTurn,
  type RewriteTurn,
} from '../lib/assistChat';
import { keys } from '../lib/platform';
import { AgentMenu, agentLabel, chatAgent, chosenEffort, type AgentSettings } from './AgentMenu';
import { AiError, DiffView, routeLabel } from './AiDialogs';
import { Dialog } from './Dialog';
import type { TextSelection } from './Editor';
import { LineDiff, lineChanges } from './LineDiff';
import { Markdown } from './Markdown';

type QuickAction = Exclude<RewriteAction, 'custom'>;

const ACTIONS: { id: QuickAction; label: string; title: string }[] = [
  { id: 'polish', label: 'Academic tone', title: 'Improve flow and academic style while keeping the meaning' },
  { id: 'grammar', label: 'Grammar', title: 'Fix only grammar, spelling and punctuation' },
  { id: 'shorten', label: 'Shorten', title: 'Shorten by about 30% without losing content' },
  { id: 'translate', label: 'Translate to English', title: 'Translate text in another language into academic English' },
];

/** What a quick edit is called in the conversation */
export const actionLabel = (a: QuickAction) => ACTIONS.find((x) => x.id === a)!.label;

const QUESTIONS = ['Which references in the .bib file are never cited?', 'Do the numbers in the abstract match the results?'];
const TASKS = ['Write “Figure” instead of “Fig.” in every section', 'Use the same name for the same quantity throughout the paper'];

const ANSWER_ONLY = 'syntex.assistAnswerOnly';

const words = (n: number) => `${n} ${n === 1 ? 'word' : 'words'}`;
const excerpt = (s: string) => {
  const t = s.trim().replace(/\s+/g, ' ');
  return t.length > 80 ? `${t.slice(0, 80)}…` : t;
};

function ChangedFile({ change: c }: { change: FileChange }) {
  const [open, setOpen] = useState(false);
  const text = c.before !== undefined || c.after !== undefined;
  const diff = useMemo(() => (text ? lineChanges(c.before ?? '', c.after ?? '') : null), [c, text]);
  return (
    <li>
      <button className="link" disabled={!diff} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {diff && (open ? '▾ ' : '▸ ')}
        {c.path}
      </button>{' '}
      <span className="muted">{c.kind}</span>{' '}
      {diff && (
        <>
          <span className="ins-count">+{diff.added}</span> <span className="del-count">−{diff.removed}</span>
        </>
      )}
      {open && diff && <LineDiff ops={diff.ops} />}
    </li>
  );
}

/** The files an agent changed, and the button that puts them back */
function Changes({ turn: t, disabled, onUndo }: { turn: AgentTurn; disabled?: boolean; onUndo: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const undo = async () => {
    if (busy || disabled) return;
    setBusy(true);
    setError(null);
    try {
      await onUndo();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="agent-changes">
      <div className="agent-changes-head">
        <span>
          {t.undone ? 'Undone' : 'Changed'}: {t.changes.length} {t.changes.length === 1 ? 'file' : 'files'}
        </span>
        {t.run && !t.undone && (
          <button onClick={() => void undo()} disabled={busy || disabled} title="Put these files back as they were before this request">
            Undo changes
          </button>
        )}
      </div>
      <ul>
        {t.changes.map((c) => (
          <ChangedFile key={c.path} change={c} />
        ))}
      </ul>
      {t.undone && t.undone.skipped.length > 0 && (
        <p className="hint">Not undone, because they changed again since or aren't text: {t.undone.skipped.join(', ')}. Earlier texts are in each file's History.</p>
      )}
      {error && <p className="form-error">{error}</p>}
    </div>
  );
}

/** A quick edit: the new text as a diff, put in the file only when accepted */
function Rewrite({ turn: t, via, onReplace, onStop }: { turn: RewriteTurn; via: string; onReplace: () => boolean; onStop: () => void }) {
  const [failed, setFailed] = useState(false);
  if (t.cannot) {
    return (
      <p className="assist-cannot">
        <b>The AI didn't make a change:</b> {t.cannot}
      </p>
    );
  }
  if (t.status === 'running') {
    return (
      <>
        <pre className="diff streaming">{t.answer || <span className="muted">{via ? `${via} is working…` : 'AI is thinking…'}</span>}</pre>
        <div className="rewrite-actions">
          <button onClick={onStop}>Stop</button>
        </div>
      </>
    );
  }
  if (t.status !== 'done') return null;
  return (
    <>
      <DiffView before={t.selection.text} after={t.answer} />
      {t.warnings.length > 0 && (
        <ul className="assist-warnings">
          {t.warnings.map((w, i) => (
            <li key={i}>⚠ {w}</li>
          ))}
        </ul>
      )}
      <div className="rewrite-actions">
        {t.applied ? (
          <span className="muted">✓ Replaced in the editor ({keys('Ctrl+Z')} there undoes it)</span>
        ) : (
          <button className="primary" onClick={() => setFailed(!onReplace())}>
            Replace text
          </button>
        )}
        <button onClick={() => void navigator.clipboard.writeText(t.answer)}>Copy</button>
      </div>
      {failed && (
        <p className="form-error">
          This text isn't in the open file any more as it was, so it couldn't be replaced. Open {t.selection.docId.split('/').slice(1).join('/')}, or select the text
          again and retry.
        </p>
      )}
    </>
  );
}

function ReadFiles({ included, omitted }: { included: string[]; omitted: string[] }) {
  if (!included.length) return null;
  return (
    <p className="assist-context" title={omitted.length ? `By name only: ${omitted.join(', ')}` : undefined}>
      Read: {included.join(', ')}
      {omitted.length > 0 && ` (+${omitted.length} other ${omitted.length === 1 ? 'file' : 'files'} by name only)`}
    </p>
  );
}

interface TurnProps {
  turn: AssistTurn;
  /** What answers it, to say so while it works */
  via: string;
  onOpenSettings: () => void;
  children?: ReactNode;
}

function Turn({ turn: t, via, onOpenSettings, children }: TurnProps) {
  return (
    <div className="ask-turn">
      <div className="ask-question">
        {t.request}
        {t.pdf && (
          <div className="ask-about">
            PDF, page {t.pdf.page}: “{excerpt(t.pdf.text)}”
          </div>
        )}
        {t.about !== undefined && (
          <div className="ask-about">{t.kind === 'rewrite' ? `${words(t.about)}: “${excerpt(t.selection.text)}”` : `about the selected text (${words(t.about)})`}</div>
        )}
      </div>
      {t.kind !== 'rewrite' && t.answer && <Markdown text={t.answer} />}
      {t.status === 'running' && t.kind === 'agent' && <p className="muted ai-busy">{t.activity || `${t.agentName} is working`}…</p>}
      {t.status === 'running' && t.kind === 'ask' && !t.answer && <p className="muted ai-busy">{via || 'AI'} is reading the project…</p>}
      {children}
      {t.status === 'stopped' && <p className="muted">Stopped.</p>}
      {t.error && <AiError message={t.error} onOpenSettings={onOpenSettings} />}
      {t.kind !== 'agent' && <ReadFiles included={t.included} omitted={t.omitted} />}
    </div>
  );
}

interface Props {
  project: string;
  file?: string;
  main?: string;
  /** The selected text, or the paragraph at the cursor */
  selection: TextSelection | null;
  /** The window was opened for the paragraph at the cursor: it counts as selected */
  useParagraph?: boolean;
  agents: AgentInfo[];
  settings: AgentSettings;
  onSettings: (s: AgentSettings) => void;
  /** Saves unsaved edits first, as the AI works with the files on disk */
  beforeSend: () => Promise<void>;
  /** Files changed on disk (after an undo) */
  onFilesChanged: () => void;
  /** Puts a quick edit's text in the editor; false if the passage isn't there any more */
  onReplace: (sel: TextSelection, text: string) => boolean;
  onOpenSettings: () => void;
  onClose: () => void;
}

/**
 * The AI assistant: one conversation for everything. With a coding agent installed, what is written
 * goes to it: it answers, or changes the project's files (listed, and can be undone). Without one,
 * an API model answers from the files. The buttons above the box rewrite the selected text, shown as
 * a diff to accept.
 */
export function AssistDialog(props: Props) {
  const { project, file, main, selection, agents, onSettings, beforeSend, onOpenSettings, onClose } = props;
  const chat = useAssistChat(project);
  const [settings, setSettings] = useState(props.settings);
  const [message, setMessage] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [about, setAbout] = useState(selection && (!selection.paragraph || props.useParagraph) ? selection : null);
  const [answerOnly, setAnswerOnly] = useState(() => localStorage.getItem(ANSWER_ONLY) === '1');
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  // What questions without an agent, and each quick edit, use (API model or agent)
  const [routing, setRouting] = useState<{ status: AiStatus; agents: AgentInfo[] } | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const sending = useRef(false);
  /** Follow the answer as it comes, unless the user scrolled up to read */
  const follow = useRef(true);
  const agent = chatAgent(agents, settings);
  const running = runningMessage(chat);
  const busy = !!running || starting;

  useEffect(() => {
    let live = true;
    Promise.all([api.aiStatus(), api.agents().catch(() => [] as AgentInfo[])])
      .then(([status, all]) => live && setRouting({ status, agents: all }))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => {
    const el = list.current;
    if (el && follow.current) el.scrollTop = el.scrollHeight;
  }, [chat]);
  const via = (slot: RewriteAction | 'ask') => (routing ? routeLabel(routing.status.routes[slot], routing.status, routing.agents) : '');

  const changeSettings = (s: AgentSettings) => {
    setSettings(s);
    onSettings(s);
  };

  const send = async () => {
    const request = message.trim();
    if (!request || busy || sending.current) return;
    sending.current = true;
    setStarting(true);
    setError(null);
    try {
      await beforeSend();
    } catch (e) {
      setError(`Couldn't save: ${(e as Error).message}`);
      sending.current = false;
      setStarting(false);
      return;
    }
    try {
      follow.current = true;
      setMessage('');
      const count = about ? wordCount(about.text) : undefined;
      if (agent) {
        void sendToAgent(
          project,
          agent.name,
          {
            agent: agent.id,
            model: settings.model[agent.id] || undefined,
            effort: chosenEffort(agent, settings) || undefined,
            message: request,
            answerOnly,
            file,
            main,
            selection: about ? { text: about.text, fromLine: about.fromLine, toLine: about.toLine } : undefined,
          },
          count,
        );
        if (!answerOnly) setAbout(null); // the agent may change that text
      } else {
        void askProject(project, request, file, about ? { text: about.text, words: count! } : undefined);
      }
    } finally {
      sending.current = false;
      setStarting(false);
    }
  };

  const quickEdit = async (action: RewriteAction) => {
    const request = action === 'custom' ? message.trim() : actionLabel(action);
    if (!about || !request || sending.current) return;
    sending.current = true;
    setStarting(true);
    setError(null);
    try {
      await beforeSend();
    } catch (e) {
      setError(`Couldn't save: ${(e as Error).message}`);
      sending.current = false;
      setStarting(false);
      return;
    }
    try {
      if (action === 'custom') setMessage('');
      follow.current = true;
      void rewriteText(project, action, request, about);
      input.current?.focus(); // for an instruction about the result
    } finally {
      sending.current = false;
      setStarting(false);
    }
  };

  const undo = async (t: AgentTurn) => {
    await beforeSend(); // an unsaved edit counts as a later change, so it isn't overwritten
    await undoAgent(project, t);
    props.onFilesChanged();
  };

  const replace = (t: RewriteTurn) => {
    if (!props.onReplace(t.selection, t.answer)) return false;
    markApplied(project, t.id);
    onClose();
    return true;
  };

  const stop = (t: AssistTurn) => void stopTurn(project, t).catch((e) => setError((e as Error).message));

  const names = agents
    .filter((a) => a.chat)
    .map((a) => `${a.name} (${a.site})`)
    .join(' or ');

  return (
    <Dialog
      title="AI assistant"
      onClose={onClose}
      wide
      footer={
        <>
          <span className="footer-note">
            {agent ? (
              <>
                Uses <b>{agentLabel(agent, settings)}</b>{' '}
                <button
                  className="link"
                  disabled={busy}
                  onClick={(e) => {
                    const b = e.currentTarget;
                    setMenu((m) => (m ? null : b));
                  }}
                >
                  change
                </button>
              </>
            ) : (
              via('ask') && (
                <>
                  Uses <b>{via('ask')}</b>{' '}
                  <button className="link" onClick={onOpenSettings}>
                    change
                  </button>
                </>
              )
            )}
          </span>
          {chat.turns.length > 0 && (
            <button onClick={() => clearChat(project)} disabled={starting || isRunning(chat)}>
              New conversation
            </button>
          )}
          <button onClick={onClose}>Close</button>
        </>
      }
    >
      <div
        className="ask-turns"
        ref={list}
        onScroll={(e) => {
          const el = e.currentTarget;
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
      >
        {chat.turns.length === 0 && (
          <div className="ask-empty">
            <p>
              {agent
                ? `Ask about the project, or say what to change: ${agent.name} reads the files and edits them itself. You see every change and can undo it.`
                : 'Ask anything about the project: the AI reads its .tex and .bib files and answers.'}{' '}
              To rewrite a passage, select it in the editor first.
            </p>
            {[...QUESTIONS, ...(agent && !answerOnly ? TASKS : [])].map((e) => (
              <button
                key={e}
                onClick={() => {
                  setMessage(e);
                  input.current?.focus();
                }}
              >
                {e}
              </button>
            ))}
          </div>
        )}
        {chat.turns.map((t) => (
          <Turn key={t.id} turn={t} via={via('ask')} onOpenSettings={onOpenSettings}>
            {t.kind === 'agent' && t.changes.length > 0 && <Changes turn={t} disabled={isRunning(chat) || isUndoing(t.id)} onUndo={() => undo(t)} />}
            {t.kind === 'rewrite' && <Rewrite turn={t} via={via(t.action)} onReplace={() => replace(t)} onStop={() => stop(t)} />}
          </Turn>
        ))}
      </div>
      {error && <p className="form-error">{error}</p>}
      {about ? (
        <div className="assist-selection">
          <div className="ask-selection">
            <span>
              {about.paragraph ? 'Paragraph at the cursor' : 'Selected text'} ({words(wordCount(about.text))}): “{excerpt(about.text)}”
            </span>
            <button className="link" onClick={() => setAbout(null)}>
              remove
            </button>
          </div>
          <div className="assist-actions">
            {ACTIONS.map((a) => (
              <button key={a.id} title={[a.title, via(a.id) && `uses ${via(a.id)}`].filter(Boolean).join('; ')} onClick={() => quickEdit(a.id)}>
                {a.label}
              </button>
            ))}
            <button
              disabled={!message.trim()}
              title={`Rewrite only this text as you describe in the box below; you see the result before it goes in the file (${keys('Ctrl+Enter')})`}
              onClick={() => quickEdit('custom')}
            >
              Apply my instruction
            </button>
          </div>
        </div>
      ) : (
        selection && (
          <div className="ask-selection">
            <button className="link" onClick={() => setAbout(selection)}>
              {selection.paragraph ? 'Use the paragraph at the cursor' : 'Use the selected text'} ({words(wordCount(selection.text))})
            </button>
          </div>
        )
      )}
      <div className="ask-input">
        <textarea
          ref={input}
          autoFocus
          rows={2}
          aria-label="Message to the AI assistant"
          placeholder={
            about
              ? keys('Ask or say what to do (Enter: send, Ctrl+Enter: rewrite only this text)')
              : agent && !answerOnly
                ? 'Ask, or say what to change… (Enter to send, Shift+Enter for a new line)'
                : 'Ask about the project… (Enter to send, Shift+Enter for a new line)'
          }
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
            e.preventDefault();
            if ((e.ctrlKey || e.metaKey) && about) quickEdit('custom');
            else void send();
          }}
        />
        {running ? (
          <button onClick={() => stop(running)}>Stop</button>
        ) : (
          <button className="primary" disabled={!message.trim() || busy} onClick={() => void send()}>
            Send
          </button>
        )}
      </div>
      {agent && (
        <label className="check assist-only">
          <input
            type="checkbox"
            checked={answerOnly}
            onChange={(e) => {
              setAnswerOnly(e.target.checked);
              localStorage.setItem(ANSWER_ONLY, e.target.checked ? '1' : '0');
            }}
          />
          <span>Only answer, don't change files</span>
        </label>
      )}
      <p className="hint">
        {running?.kind === 'agent'
          ? 'You can close this window; the agent goes on working and SynTeX tells you when it has finished.'
          : agent
            ? "It can't run commands. It uses your own subscription; the files it reads are sent to its provider."
            : `Files are sent to the AI chosen in AI settings; it doesn't see figures or PDFs, and can be wrong. To have it change files across the project, install a coding agent${names && `: ${names}`}; then sign in to it and restart SynTeX.`}
      </p>
      {menu && <AgentMenu agents={agents.filter((a) => a.chat)} settings={settings} onChange={changeSettings} onClose={() => setMenu(null)} anchor={menu} />}
    </Dialog>
  );
}
