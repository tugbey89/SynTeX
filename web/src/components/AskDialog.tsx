import { useEffect, useRef, useState } from 'react';
import { api, type AgentInfo, type AiStatus } from '../api';
import { AiError, AssistTabs, routeLabel, type AssistNav } from './AiDialogs';
import { Dialog } from './Dialog';
import type { TextSelection } from './Editor';
import { Markdown } from './Markdown';

interface Turn {
  question: string;
  answer: string;
  /** Words of the selection it was asked about */
  about?: number;
  included: string[];
  omitted: string[];
}

/** Conversations by project, so closing the window to look at a file doesn't lose them (until SynTeX is reloaded) */
const conversations = new Map<string, Turn[]>();

const EXAMPLES = [
  'Which references in the .bib file are never cited?',
  'Are the abbreviations defined where they are first used?',
  'Do the numbers in the abstract match the results?',
];

const wordCount = (s: string) => s.split(/\s+/).filter(Boolean).length;

interface Props {
  project: string;
  /** The file open in the editor */
  file?: string;
  /** The selection (or the paragraph at the cursor), for the "Edit text" tab; a real selection goes with the question */
  selection: TextSelection | null;
  /** Saves unsaved edits first, as the AI reads the files on disk */
  beforeAsk: () => Promise<void>;
  nav: AssistNav;
  onOpenSettings: () => void;
  onClose: () => void;
}

/** Questions about the project: the AI reads its files and answers; nothing is changed. */
export function AskDialog({ project, file, selection, beforeAsk, nav, onOpenSettings, onClose }: Props) {
  const [turns, setTurns] = useState<Turn[]>(() => conversations.get(project) ?? []);
  const [pending, setPending] = useState<Turn | null>(null);
  const [question, setQuestion] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [about, setAbout] = useState(selection && !selection.paragraph ? selection.text : '');
  const [routing, setRouting] = useState<{ status: AiStatus; agents: AgentInfo[] } | null>(null);
  const abort = useRef<AbortController | null>(null);
  const list = useRef<HTMLDivElement>(null);
  /** Follow the answer as it comes, unless the user scrolled up to read */
  const follow = useRef(true);

  useEffect(() => () => abort.current?.abort(), []);
  useEffect(() => {
    Promise.all([api.aiStatus(), api.agents().catch(() => [] as AgentInfo[])])
      .then(([status, agents]) => setRouting({ status, agents }))
      .catch(() => {});
  }, []);
  useEffect(() => {
    const el = list.current;
    if (el && follow.current) el.scrollTop = el.scrollHeight;
  }, [turns, pending]);
  const via = routing ? routeLabel(routing.status.routes.ask, routing.status, routing.agents) : '';

  const send = async (text: string) => {
    const q = text.trim();
    if (!q || pending) return;
    const ctrl = new AbortController();
    abort.current = ctrl;
    let turn: Turn = { question: q, answer: '', about: about.trim() ? wordCount(about) : undefined, included: [], omitted: [] };
    const update = (change: Partial<Turn>) => {
      turn = { ...turn, ...change };
      setPending(turn);
    };
    follow.current = true;
    setPending(turn);
    setQuestion('');
    setError(null);
    try {
      await beforeAsk();
      const history = turns.map((t) => ({ question: t.question, answer: t.answer }));
      let done = false;
      for await (const ev of api.aiAsk({ project, file, question: q, history, selection: about || undefined }, ctrl.signal)) {
        if (ev.t === 'context') update({ included: ev.included, omitted: ev.omitted });
        else if (ev.t === 'delta') update({ answer: turn.answer + ev.text });
        else if (ev.t === 'done') done = true;
        else throw new Error(ev.message);
      }
      if (!done) throw new Error('The connection was lost before the answer was complete.');
      if (!turn.answer.trim()) throw new Error('The AI gave no answer. Try again.');
      const next = [...turns, turn];
      conversations.set(project, next);
      setTurns(next);
    } catch (e) {
      setQuestion((now) => now || q); // to send again
      if (!ctrl.signal.aborted) setError((e as Error).message);
    } finally {
      setPending(null);
    }
  };

  const clear = () => {
    conversations.delete(project);
    setTurns([]);
    setError(null);
  };

  const shown = pending ? [...turns, pending] : turns;
  return (
    <Dialog
      title="AI assistant"
      onClose={onClose}
      wide
      footer={
        <>
          <span className="footer-note">
            {via && (
              <>
                Uses <b>{via}</b>{' '}
                <button className="link" onClick={onOpenSettings}>
                  change
                </button>
              </>
            )}
          </span>
          {turns.length > 0 && (
            <button onClick={clear} disabled={!!pending}>
              New conversation
            </button>
          )}
          <button onClick={onClose}>Close</button>
        </>
      }
    >
      <AssistTabs tab="ask" nav={nav} />
      <div
        className="ask-turns"
        ref={list}
        onScroll={(e) => {
          const el = e.currentTarget;
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
      >
        {shown.length === 0 && (
          <div className="ask-empty">
            <p>Ask anything about this project. The AI reads its .tex and .bib files and answers; it changes nothing.</p>
            {EXAMPLES.map((e) => (
              <button key={e} onClick={() => void send(e)}>
                {e}
              </button>
            ))}
          </div>
        )}
        {shown.map((t, i) => (
          <div key={i} className="ask-turn">
            <div className="ask-question">
              {t.question}
              {t.about !== undefined && <div className="ask-about">about the selected text ({t.about} {t.about === 1 ? 'word' : 'words'})</div>}
            </div>
            {t.answer ? <Markdown text={t.answer} /> : <p className="muted ai-busy">{via ? `${via} is reading the project…` : 'AI is reading the project…'}</p>}
            {t.included.length > 0 && (
              <p className="assist-context" title={t.omitted.length ? `By name only: ${t.omitted.join(', ')}` : undefined}>
                Read: {t.included.join(', ')}
                {t.omitted.length > 0 && ` (+${t.omitted.length} other ${t.omitted.length === 1 ? 'file' : 'files'} by name only)`}
              </p>
            )}
          </div>
        ))}
      </div>
      {error && <AiError message={error} onOpenSettings={onOpenSettings} />}
      {about.trim() && (
        <div className="ask-selection">
          <span>About the selected text: “{about.trim().replace(/\s+/g, ' ').slice(0, 80)}{about.trim().length > 80 ? '…' : ''}”</span>
          <button className="link" onClick={() => setAbout('')}>
            remove
          </button>
        </div>
      )}
      <div className="ask-input">
        <textarea
          autoFocus
          rows={2}
          aria-label="Question about the project"
          placeholder="Ask about the project… (Enter to send, Shift+Enter for a new line)"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
            e.preventDefault();
            void send(question);
          }}
        />
        {pending ? (
          <button onClick={() => abort.current?.abort()}>Stop</button>
        ) : (
          <button className="primary" disabled={!question.trim()} onClick={() => void send(question)}>
            Ask
          </button>
        )}
      </div>
      <p className="hint">
        Files are sent to the AI chosen in AI settings. It reads other text files (.sty, .cls, .csv…) when you name them, but not figures
        or PDFs. It can be wrong; check what matters.
      </p>
    </Dialog>
  );
}
