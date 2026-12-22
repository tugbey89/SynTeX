import { useEffect, useRef, useState } from 'react';
import type { PdfPassage } from '../../../shared/pdfPassage.ts';
import { isRunning, runningMessage, stopTurn, useAssistChat, wordCount, type AssistTurn } from '../lib/assistChat';
import type { PdfBox } from './PdfViewer';
import { AiError } from './AiDialogs';
import { Icon } from './Icon';
import { Markdown } from './Markdown';

/** What was selected in the PDF, and where it stands on the page */
export interface PdfSelection {
  text: string;
  page: number;
  /** For a single word: its sentence */
  sentence?: string;
  boxes: Omit<PdfBox, 'page'>[];
}

/** Asking AI about a passage of the PDF; the conversation is the AI assistant's. */
export interface PdfAsk {
  project: string;
  /** AI is set up */
  ready: boolean;
  /** What answers, e.g. "Claude Code" */
  via: string;
  send: (selection: PdfSelection, question: string) => Promise<void>;
  openSettings: () => void;
  openAssistant: () => void;
}

interface AskProps {
  ask: PdfAsk;
  selection: PdfSelection;
}

const QUESTIONS = ['Explain this', 'Is anything here wrong or unclear?'];

const isAbout = (t: AssistTurn, s: PdfSelection) => t.kind !== 'rewrite' && t.pdf?.page === s.page && t.pdf.text === s.text;

/** The questions asked about this passage and their answers */
export function PdfAnswers({ ask, selection }: AskProps) {
  const turns = useAssistChat(ask.project).turns.filter((t) => isAbout(t, selection));
  const last = useRef<HTMLDivElement>(null);
  const lastId = turns.at(-1)?.id;

  // A new question moves to the top of the popup, so its answer is read from the start
  useEffect(() => {
    const el = last.current;
    const body = el?.closest('.word-body');
    if (el && body) body.scrollTop += el.getBoundingClientRect().top - body.getBoundingClientRect().top - 8;
  }, [lastId]);

  if (!turns.length) return null;
  return (
    <div className="pdf-ask">
      {turns.map((t) => (
        <div key={t.id} data-turn={t.id} className="ask-turn" ref={t.id === lastId ? last : undefined}>
          <div className="ask-question">{t.request}</div>
          {t.answer && <Markdown text={t.answer} />}
          {t.status === 'running' && (t.kind === 'agent' || !t.answer) && (
            <p className="muted ai-busy">{(t.kind === 'agent' && t.activity) || `${ask.via} is reading the paper`}…</p>
          )}
          {t.status === 'stopped' && <p className="muted">Stopped.</p>}
          {t.error && <AiError message={t.error} onOpenSettings={ask.openSettings} />}
        </div>
      ))}
    </div>
  );
}

/** The box to write the question in */
export function PdfAskBox({ ask, selection, focus = false }: AskProps & { focus?: boolean }) {
  const chat = useAssistChat(ask.project);
  const [question, setQuestion] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const running = runningMessage(chat);
  const mine = !!running && isAbout(running, selection);
  const asked = chat.turns.some((t) => isAbout(t, selection));

  // Not scrolled to: the popup is where the pointer is
  useEffect(() => {
    if (focus) input.current?.focus({ preventScroll: true });
  }, [focus, selection]);

  if (!ask.ready) {
    return (
      <div className="pdf-ask-box">
        <button className="link" onClick={ask.openSettings}>
          Set up AI to ask about this
        </button>
      </div>
    );
  }

  const send = (text: string) => {
    const q = text.trim();
    if (!q || running || starting) return;
    setQuestion('');
    setError(null);
    setStarting(true);
    ask
      .send(selection, q)
      .catch((e: Error) => {
        setError(e.message);
        setQuestion(q);
      })
      .finally(() => setStarting(false));
  };

  return (
    <div className="pdf-ask-box">
      {!asked && !running && (
        <div className="pdf-ask-quick">
          {QUESTIONS.map((q) => (
            <button key={q} disabled={starting} onClick={() => send(q)}>
              {q}
            </button>
          ))}
        </div>
      )}
      {error && <p className="form-error">{error}</p>}
      <div className="ask-input">
        <textarea
          ref={input}
          rows={1}
          aria-label="Question about the selected text"
          placeholder={asked ? 'Ask more about this…' : `Ask ${ask.via} about this…`}
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={(e) => {
            const el = e.currentTarget;
            // Nothing is selected in the box: Ctrl+C means the text selected in the PDF
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c' && el.selectionStart === el.selectionEnd) {
              e.preventDefault();
              void navigator.clipboard.writeText(selection.text);
              return;
            }
            if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
            e.preventDefault();
            send(question);
          }}
        />
        {mine ? (
          <button onClick={() => void stopTurn(ask.project, running).catch((e: Error) => setError(e.message))}>Stop</button>
        ) : (
          <button className="primary" disabled={!question.trim() || !!running || starting} onClick={() => send(question)} title="Send (Enter)">
            Ask
          </button>
        )}
      </div>
      {running && !mine && <p className="hint">The AI assistant is still answering another message.</p>}
      {asked && (
        <button className="link pdf-ask-open" onClick={ask.openAssistant} title="Go on with this conversation in the AI assistant, where changes can be asked for too" disabled={starting}>
          Open in the assistant{isRunning(chat) ? '' : ' to have something changed'}
        </button>
      )}
    </div>
  );
}

interface PopupProps extends AskProps {
  /** Position in the scroller's content; above: the popup's bottom edge is at top */
  pos: { left: number; top: number; above: boolean; width: number };
  onClose: () => void;
}

/** Text dragged over in the PDF, with translation off: ask about it, or copy it. */
export function SelectionPopup({ ask, selection, pos, onClose }: PopupProps) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const copy = () => {
    void navigator.clipboard.writeText(selection.text).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    });
  };
  const count = wordCount(selection.text);
  return (
    <div className={`cite-popup word-popup${pos.above ? ' above' : ''}`} style={{ left: pos.left, top: pos.top, width: pos.width }}>
      <div className="cite-head">
        <span className="word-title">
          <strong>Selected text</strong>
          <span className="muted">
            {' '}
            · {count} {count === 1 ? 'word' : 'words'}
          </span>
        </span>
        <span className="spacer" />
        <button className="cite-icon" onClick={copy} title="Copy the selected text">
          <Icon name={copied ? 'check' : 'filetext'} size={14} />
        </button>
        <button className="cite-icon" onClick={onClose} title="Close (Esc)">
          <Icon name="plus" size={15} className="rotate45" />
        </button>
      </div>
      <div className="cite-body word-body">
        <div className="passage-source">{selection.text}</div>
        <PdfAnswers ask={ask} selection={selection} />
      </div>
      <PdfAskBox ask={ask} selection={selection} focus />
    </div>
  );
}

/** The passage as it's sent and kept with the question */
export const passageOf = (s: PdfSelection, source?: PdfPassage['source']): PdfPassage => ({ text: s.text, page: s.page, sentence: s.sentence, source });
