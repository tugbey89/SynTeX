import { useEffect, useRef, useState } from 'react';
import type { NoteAnchor, NoteThread } from '../../../shared/notes.ts';
import { Icon } from './Icon';
import { when } from './HistoryDialog';

export interface NoteDraft {
  file: string;
  anchor: NoteAnchor;
}
/** A note with where its words are now; null when they're no longer in the text */
export type PlacedNote = NoteThread & { place: { from: number; to: number; line: number } | null };

interface Props {
  notes: PlacedNote[];
  /** The name new notes are signed with */
  author: string;
  onAuthor: (name: string) => void;
  /** A new note being written */
  draft: NoteDraft | null;
  onDraft: (d: NoteDraft | null) => void;
  /** Starts a note on the selection; false when there's no text to put it on */
  onNew: () => boolean;
  active: string | null;
  onActivate: (id: string) => void;
  onOpen: (n: PlacedNote) => void;
  /** Resolves to false (with a message shown) when it couldn't be saved */
  onAdd: (d: NoteDraft, text: string) => Promise<boolean>;
  onReply: (n: NoteThread, text: string) => Promise<boolean>;
  onAct: (n: NoteThread, what: 'resolve' | 'reopen' | 'delete') => Promise<boolean>;
  /** Others get the notes (Google Drive) */
  shared: boolean;
}

/** Notes on the text: written by co-authors, answered and resolved, never part of the PDF. */
export function NotesPanel(props: Props) {
  const { notes, author, draft, active } = props;
  const [showResolved, setShowResolved] = useState(false);
  const [naming, setNaming] = useState(false);
  const [hint, setHint] = useState(false);
  const list = useRef<HTMLUListElement>(null);
  const open = notes.filter((n) => !n.resolved);
  const resolved = notes.filter((n) => n.resolved);
  const shown = showResolved ? notes : open;
  const activeResolved = !!active && resolved.some((n) => n.id === active);

  useEffect(() => {
    if (activeResolved) setShowResolved(true);
  }, [activeResolved]);
  useEffect(() => {
    if (!active) return;
    const escaped = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(active) : active.replace(/["\\]/g, '\\$&');
    list.current?.querySelector(`[data-note="${escaped}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active, showResolved]);

  const byFile = new Map<string, PlacedNote[]>();
  for (const n of shown) byFile.set(n.file, [...(byFile.get(n.file) ?? []), n]);
  const needName = !author || naming;

  return (
    <div className="notes-panel">
      <div className="sidebar-title">
        <span>Notes</span>
        <span className="spacer" />
        {resolved.length > 0 && (
          <button className={`notes-filter${showResolved ? ' on' : ''}`} aria-pressed={showResolved} onClick={() => setShowResolved((s) => !s)}>
            {resolved.length} resolved
          </button>
        )}
        <button className="icon-btn" title="Add a note on the selected text" onClick={() => setHint(!props.onNew())}>
          <Icon name="plus" size={14} />
        </button>
      </div>
      {needName && <NameForm initial={author} onDone={(n) => (n && props.onAuthor(n), setNaming(false))} />}
      {hint && !draft && <p className="notes-empty">Select the words the note is about in the editor first.</p>}
      {draft && (
        <div className="note active">
          <blockquote>{draft.anchor.quote}</blockquote>
          <NoteForm
            placeholder="Your note"
            action="Add note"
            autoFocus={!needName}
            disabled={!author}
            onCancel={() => props.onDraft(null)}
            onSubmit={(text) => props.onAdd(draft, text)}
          />
        </div>
      )}
      {!notes.length && !draft && (
        <p className="notes-empty">
          No notes yet. Select some text, right-click and choose <b>Add a note…</b> Notes stay out of the PDF
          {props.shared ? ' and reach your co-authors through Google Drive.' : '. In a project shared with Google Drive your co-authors see them too.'}
        </p>
      )}
      {notes.length > 0 && !shown.length && !draft && <p className="notes-empty">All notes are resolved.</p>}
      <ul ref={list}>
        {[...byFile].map(([file, items]) => (
          <li key={file}>
            <div className="notes-file" title={file}>
              {file}
            </div>
            {items.map((n) => (
              <NoteCard key={n.id} {...props} note={n} active={n.id === active} canWrite={!!author} />
            ))}
          </li>
        ))}
      </ul>
      {author && !naming && (notes.length > 0 || draft) && (
        <p className="notes-me muted">
          You write as {author}.{' '}
          <button className="link" onClick={() => setNaming(true)}>
            Change
          </button>
        </p>
      )}
    </div>
  );
}

function NoteCard({ note: n, active, canWrite, onActivate, onOpen, onReply, onAct }: Omit<Props, 'active'> & { note: PlacedNote; active: boolean; canWrite: boolean }) {
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const act = async (what: 'resolve' | 'reopen' | 'delete') => {
    if (busy) return;
    setBusy(true);
    try {
      await onAct(n, what);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div
      className={`note${active ? ' active' : ''}${n.resolved ? ' resolved' : ''}`}
      data-note={n.id}
      onClick={() => {
        onActivate(n.id);
        if (!active) onOpen(n);
      }}
    >
      <blockquote title={n.anchor.quote}>{n.anchor.quote}</blockquote>
      {!n.place && <div className="note-lost">These words are no longer in the text (they were near line {n.anchor.line}).</div>}
      <NoteText by={n.by} at={n.at} text={n.text} line={n.place?.line} />
      {n.replies.map((r) => (
        <NoteText key={r.id} by={r.by} at={r.at} text={r.text} />
      ))}
      {n.resolved && <div className="note-done muted">Resolved{n.resolved.by ? ` by ${n.resolved.by}` : ''}</div>}
      {active && (
        <div onClick={(e) => e.stopPropagation()}>
          {!n.resolved && canWrite && <NoteForm placeholder="Reply" action="Reply" quiet onSubmit={(text) => onReply(n, text)} />}
          <div className="note-actions">
            <button className="link" disabled={busy} onClick={() => void act(n.resolved ? 'reopen' : 'resolve')}>
              {n.resolved ? 'Open again' : 'Resolve'}
            </button>
            {deleting ? (
              <>
                <button className="link danger-link" disabled={busy} onClick={() => void act('delete')}>
                  Delete for everyone
                </button>
                <button className="link" onClick={() => setDeleting(false)}>
                  Keep
                </button>
              </>
            ) : (
              <button className="link" onClick={() => setDeleting(true)}>
                Delete
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function NoteText({ by, at, text, line }: { by: string; at: number; text: string; line?: number }) {
  return (
    <div className="note-text">
      <div className="note-by">
        <b>{by || 'Unknown'}</b> <span className="muted">{when(at)}{line ? ` · line ${line}` : ''}</span>
      </div>
      <div>{text}</div>
    </div>
  );
}

function NoteForm({ placeholder, action, autoFocus, quiet, disabled, onSubmit, onCancel }: {
  placeholder: string;
  action: string;
  autoFocus?: boolean;
  /** The button shows once something is typed */
  quiet?: boolean;
  disabled?: boolean;
  onSubmit: (text: string) => Promise<boolean>;
  onCancel?: () => void;
}) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!text.trim() || busy || disabled) return;
    setBusy(true);
    try {
      if (await onSubmit(text.trim())) setText('');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="note-form">
      <textarea
        value={text}
        placeholder={placeholder}
        rows={quiet && !text ? 1 : 3}
        autoFocus={autoFocus}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void submit();
          if (e.key === 'Escape' && onCancel) {
            e.preventDefault();
            onCancel();
          }
        }}
      />
      {(!quiet || text) && (
        <div className="note-actions">
          <button className="primary" disabled={busy || disabled || !text.trim()} onClick={() => void submit()}>
            {action}
          </button>
          {onCancel && <button onClick={onCancel}>Cancel</button>}
        </div>
      )}
    </div>
  );
}

function NameForm({ initial, onDone }: { initial: string; onDone: (name: string) => void }) {
  const [name, setName] = useState(initial);
  return (
    <form
      className="notes-name"
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim()) onDone(name.trim().slice(0, 80));
      }}
    >
      <label>
        Your name, shown on your notes
        <input value={name} onChange={(e) => setName(e.target.value)} autoFocus spellCheck={false} />
      </label>
      <button className="primary" disabled={!name.trim()}>
        Save
      </button>
    </form>
  );
}
