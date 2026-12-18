import { useEffect, useMemo, useRef, useState } from 'react';
import { api, type AgentInfo, type FileChange } from '../api';
import { clearAgentChat, sendToAgent, undoAgent, useAgentChat, type AgentTurn } from '../lib/agentChat';
import { AgentMenu, agentLabel, chatAgent, chosenEffort, type AgentSettings } from './AgentMenu';
import { AssistTabs, type AssistNav } from './AiDialogs';
import { Dialog } from './Dialog';
import type { TextSelection } from './Editor';
import { LineDiff, lineChanges } from './LineDiff';
import { Markdown } from './Markdown';

const EXAMPLES = [
  'Write “Figure” instead of “Fig.” in every section',
  'Remove the references that are never cited from the .bib file',
  'Use the same name for the same quantity throughout the paper',
];

const wordCount = (s: string) => s.split(/\s+/).filter(Boolean).length;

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

function Turn({ turn: t, onUndo }: { turn: AgentTurn; onUndo: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const undo = async () => {
    setBusy(true);
    setError(null);
    await onUndo().catch((e) => setError((e as Error).message));
    setBusy(false);
  };
  return (
    <div className="ask-turn">
      <div className="ask-question">
        {t.request}
        {t.about !== undefined && <div className="ask-about">about the selected text ({t.about} {t.about === 1 ? 'word' : 'words'})</div>}
      </div>
      {t.answer && <Markdown text={t.answer} />}
      {t.status === 'running' && <p className="muted ai-busy">{t.activity || `${t.agentName} is working`}…</p>}
      {t.status === 'stopped' && <p className="muted">Stopped.</p>}
      {t.error && <p className="form-error">{t.error}</p>}
      {t.changes.length > 0 && (
        <div className="agent-changes">
          <div className="agent-changes-head">
            <span>
              {t.undone ? 'Undone' : 'Changed'}: {t.changes.length} {t.changes.length === 1 ? 'file' : 'files'}
            </span>
            {t.run && !t.undone && (
              <button onClick={() => void undo()} disabled={busy} title="Put these files back as they were before this request">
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
      )}
    </div>
  );
}

interface Props {
  project: string;
  file?: string;
  main?: string;
  selection: TextSelection | null;
  agents: AgentInfo[];
  settings: AgentSettings;
  onSettings: (s: AgentSettings) => void;
  /** Saves unsaved edits first, as the agent works on the files on disk */
  beforeSend: () => Promise<void>;
  /** Files changed on disk (after an undo) */
  onFilesChanged: () => void;
  nav: AssistNav;
  onClose: () => void;
}

/** A coding agent works on the project's files; its changes are listed and can be undone. */
export function AgentDialog({ project, file, main, selection, agents, settings: initial, onSettings, beforeSend, onFilesChanged, nav, onClose }: Props) {
  const chat = useAgentChat(project);
  const [settings, setSettings] = useState(initial);
  const [message, setMessage] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [about, setAbout] = useState(selection && !selection.paragraph ? selection : null);
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const agent = chatAgent(agents, settings);
  const busy = chat.running || starting;

  useEffect(() => {
    const el = list.current;
    if (el && follow.current) el.scrollTop = el.scrollHeight;
  }, [chat]);

  const change = (s: AgentSettings) => {
    setSettings(s);
    onSettings(s);
  };

  const send = async (text: string) => {
    const request = text.trim();
    if (!request || busy || !agent) return;
    setStarting(true);
    setError(null);
    try {
      await beforeSend();
    } catch (e) {
      setError(`Couldn't save: ${(e as Error).message}`);
      setStarting(false);
      return;
    }
    follow.current = true;
    setMessage('');
    setAbout(null);
    void sendToAgent(
      project,
      agent.name,
      {
        agent: agent.id,
        model: settings.model[agent.id] || undefined,
        effort: chosenEffort(agent, settings) || undefined,
        message: request,
        file,
        main,
        selection: about ? { text: about.text, fromLine: about.fromLine, toLine: about.toLine } : undefined,
      },
      about ? wordCount(about.text) : undefined,
    );
    setStarting(false);
  };

  const undo = async (run: string) => {
    await beforeSend(); // an unsaved edit counts as a later change, so it isn't overwritten
    await undoAgent(project, run);
    onFilesChanged();
  };

  return (
    <Dialog
      title="AI assistant"
      onClose={onClose}
      wide
      footer={
        <>
          <span className="footer-note">
            {agent && (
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
            )}
          </span>
          {chat.turns.length > 0 && (
            <button onClick={() => clearAgentChat(project)} disabled={busy}>
              New conversation
            </button>
          )}
          <button onClick={onClose}>Close</button>
        </>
      }
    >
      <AssistTabs tab="agent" nav={nav} />
      {!agent ? (
        <p>
          Changing the project's files needs a coding agent on this computer: install{' '}
          {agents
            .filter((a) => a.chat)
            .map((a) => `${a.name} (${a.site})`)
            .join(' or ')}
          , sign in to it, and restart SynTeX.
        </p>
      ) : (
        <>
          <div
            className="ask-turns agent-turns"
            ref={list}
            onScroll={(e) => {
              const el = e.currentTarget;
              follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
            }}
          >
            {chat.turns.length === 0 && (
              <div className="ask-empty">
                <p>Say what to do, and {agent.name} changes the project's files itself. You see every change and can undo it.</p>
                {EXAMPLES.map((e) => (
                  <button key={e} onClick={() => setMessage(e)}>
                    {e}
                  </button>
                ))}
              </div>
            )}
            {chat.turns.map((t, i) => (
              <Turn key={i} turn={t} onUndo={() => undo(t.run!)} />
            ))}
          </div>
          {error && <p className="form-error">{error}</p>}
          {about && (
            <div className="ask-selection">
              <span>About the selected text: “{about.text.trim().replace(/\s+/g, ' ').slice(0, 80)}{about.text.trim().length > 80 ? '…' : ''}”</span>
              <button className="link" onClick={() => setAbout(null)}>
                remove
              </button>
            </div>
          )}
          <div className="ask-input">
            <textarea
              autoFocus
              rows={2}
              aria-label="What the agent should do"
              placeholder="What should it do? (Enter to send, Shift+Enter for a new line)"
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
                e.preventDefault();
                void send(message);
              }}
            />
            {chat.running ? (
              <button onClick={() => void api.agentStop(project).catch((e) => setError((e as Error).message))}>Stop</button>
            ) : (
              <button className="primary" disabled={!message.trim() || busy} onClick={() => void send(message)}>
                Send
              </button>
            )}
          </div>
          <p className="hint">
            {chat.running
              ? 'You can close this window; the agent goes on working and SynTeX tells you when it has finished.'
              : "It edits files but can't run commands. It uses your own subscription; the files it reads are sent to its provider."}
          </p>
        </>
      )}
      {menu && <AgentMenu agents={agents.filter((a) => a.chat)} settings={settings} onChange={change} onClose={() => setMenu(null)} anchor={menu} />}
    </Dialog>
  );
}
