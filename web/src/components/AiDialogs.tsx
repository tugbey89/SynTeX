import { useEffect, useRef, useState } from 'react';
import { diffWords } from '../../../shared/diff.ts';
import { api, type AiSource, type Diagnostic, type FixEdit, type RewriteAction } from '../api';
import { Dialog, useAsyncAction } from './Dialog';
import type { TextSelection } from './Editor';

/** Word-level diff: deletions in red strikethrough, insertions in green. */
export function DiffView({ before, after }: { before: string; after: string }) {
  const ops = diffWords(before, after);
  return (
    <pre className="diff">
      {ops.map((o, i) =>
        o.op === 'eq' ? (
          <span key={i}>{o.text}</span>
        ) : (
          <span key={i} className={o.op}>
            {o.text}
          </span>
        ),
      )}
    </pre>
  );
}

const NO_CREDENTIALS = 'Claude API not connected';

function AiError({ message, onOpenSettings }: { message: string; onOpenSettings: () => void }) {
  return (
    <div className="form-error">
      {message}
      {(message.startsWith(NO_CREDENTIALS) || message.startsWith('Invalid API key')) && (
        <>
          {' '}
          <button className="link" onClick={onOpenSettings}>
            Open AI settings
          </button>
        </>
      )}
    </div>
  );
}

// --- Ayarlar ---------------------------------------------------------------

const SOURCE_TEXT: Record<Exclude<AiSource, null>, string> = {
  settings: 'Using the API key saved in SynTeX settings.',
  env: 'Using the ANTHROPIC_API_KEY environment variable.',
  profile: 'Using the session created with `ant auth login`.',
};

export function AiSettingsDialog({ onChanged, onClose }: { onChanged: (s: AiSource) => void; onClose: () => void }) {
  const [source, setSource] = useState<AiSource | undefined>(undefined);
  const [model, setModel] = useState('');
  const [key, setKey] = useState('');
  const { busy, error, run } = useAsyncAction();

  useEffect(() => {
    api.aiStatus().then((s) => {
      setSource(s.source);
      setModel(s.model);
    });
  }, []);

  const save = (k: string | null) =>
    run(async () => {
      const r = await api.aiSetKey(k);
      setSource(r.source);
      setKey('');
      onChanged(r.source);
    });

  return (
    <Dialog
      title="AI settings (Claude API)"
      onClose={onClose}
      footer={
        <>
          {source === 'settings' && (
            <button className="danger-text" disabled={busy} onClick={() => save(null)}>
              Delete saved key
            </button>
          )}
          <span className="spacer" />
          <button onClick={onClose}>Close</button>
          <button className="primary" disabled={busy || !key.trim()} onClick={() => save(key)}>
            Save
          </button>
        </>
      }
    >
      <p className={source ? 'ok-text' : 'muted'}>
        {source === undefined ? 'Checking…' : source ? `✓ ${SOURCE_TEXT[source]}` : 'Not connected yet.'}
        {model && <span className="muted"> Model: {model}</span>}
      </p>
      <p className="hint">
        Easiest: run <code>ant auth login</code> in a terminal and sign in with your Claude Console account in the browser; no
        key needed. Or set the <code>ANTHROPIC_API_KEY</code> environment variable, or paste a key below.
      </p>
      <label className="field">
        <span>API key</span>
        <input
          type="password"
          autoComplete="off"
          placeholder="sk-ant-…"
          value={key}
          onChange={(e) => setKey(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && key.trim() && save(key)}
        />
      </label>
      <p className="hint">
        The key is stored only on this computer, in <code>~/.config/syntex/settings.json</code> (readable only by you), and is
        never sent back to the browser. AI requests send the selected text and paper content to Anthropic; usage is billed to
        your API account.
      </p>
      {error && <p className="form-error">{error}</p>}
    </Dialog>
  );
}

// --- Compile error fix --------------------------------------------------------------

export interface FixRequest {
  path: string;
  content: string;
  diagnostics: Diagnostic[];
  log?: string;
}

interface FixProps {
  request: FixRequest;
  onApply: (path: string, edits: FixEdit[]) => boolean;
  onOpenSettings: () => void;
  onClose: () => void;
}

export function FixDialog({ request, onApply, onOpenSettings, onClose }: FixProps) {
  const [result, setResult] = useState<{ explanation: string; edits: FixEdit[] } | null>(null);
  const [applyError, setApplyError] = useState<string | null>(null);
  const { busy, error, run } = useAsyncAction();

  const ask = () => run(async () => setResult(await api.aiFix(request)));
  useEffect(() => {
    ask();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const apply = () => {
    if (!result) return;
    if (onApply(request.path, result.edits)) onClose();
    else setApplyError('The file changed in the meantime, so the fix couldn\'t be applied. Compile again and retry.');
  };

  const errors = request.diagnostics.filter((d) => d.severity === 'error');

  return (
    <Dialog
      title="Fix compile error with AI"
      onClose={onClose}
      wide
      footer={
        <>
          <span className="footer-note">The change is applied in the editor; undo with Ctrl+Z, or save and compile with Ctrl+S.</span>
          <button onClick={onClose}>Cancel</button>
          {result && !result.edits.length && (
            <button onClick={ask} disabled={busy}>
              Try again
            </button>
          )}
          <button className="primary" disabled={busy || !result?.edits.length} onClick={apply}>
            Apply fix
          </button>
        </>
      }
    >
      <ul className="fix-errors">
        {errors.slice(0, 5).map((d, i) => (
          <li key={i}>
            <span className="loc">
              {d.file ?? request.path}
              {d.line != null && `:${d.line}`}
            </span>{' '}
            {d.message}
          </li>
        ))}
      </ul>
      {busy && <p className="muted ai-busy">Claude is looking at the error…</p>}
      {error && <AiError message={error} onOpenSettings={onOpenSettings} />}
      {result && (
        <>
          <p className="ai-explanation">{result.explanation}</p>
          {result.edits.length === 0 && <p className="muted">No changes were suggested for this file.</p>}
          {result.edits.map((e, i) => (
            <div key={i} className="hunk">
              <div className="hunk-head">
                {request.path}:{e.startLine}
                {e.endLine !== e.startLine && `–${e.endLine}`}
              </div>
              <DiffView before={e.original} after={e.replacement} />
            </div>
          ))}
        </>
      )}
      {applyError && <p className="form-error">{applyError}</p>}
    </Dialog>
  );
}

// --- Writing assistant ----------------------------------------------------------

const ACTIONS: { id: RewriteAction; label: string; title: string }[] = [
  { id: 'polish', label: 'Academic tone', title: 'Improve flow and academic style while keeping the meaning' },
  { id: 'grammar', label: 'Grammar', title: 'Fix only grammar, spelling and punctuation' },
  { id: 'shorten', label: 'Shorten', title: 'Shorten by about 30% without losing content' },
  { id: 'translate', label: 'Translate to English', title: 'Translate text in another language into academic English' },
];

interface AssistProps {
  selection: TextSelection;
  onReplace: (sel: TextSelection, text: string) => boolean;
  onOpenSettings: () => void;
  onClose: () => void;
}

export function AssistDialog({ selection, onReplace, onOpenSettings, onClose }: AssistProps) {
  const [action, setAction] = useState<RewriteAction | null>(null);
  const [instruction, setInstruction] = useState('');
  const [streamed, setStreamed] = useState('');
  const [final, setFinal] = useState<{ text: string; warnings: string[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => () => abort.current?.abort(), []);

  const start = async (a: RewriteAction) => {
    if (a === 'custom' && !instruction.trim()) return;
    abort.current?.abort();
    const ctrl = new AbortController();
    abort.current = ctrl;
    setAction(a);
    setStreamed('');
    setFinal(null);
    setError(null);
    setBusy(true);
    try {
      const events = api.aiRewrite(
        { text: selection.text, action: a, instruction: a === 'custom' ? instruction : undefined, before: selection.before, after: selection.after },
        ctrl.signal,
      );
      for await (const ev of events) {
        if (ev.t === 'delta') setStreamed((s) => s + ev.text);
        else if (ev.t === 'done') setFinal({ text: ev.text, warnings: ev.warnings });
        else if (ev.t === 'error') setError(ev.message);
      }
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setError((e as Error).message);
    } finally {
      if (abort.current === ctrl) setBusy(false);
    }
  };

  const replace = () => {
    if (!final) return;
    if (onReplace(selection, final.text)) onClose();
    else setError('The selected text changed in the meantime, so the edit couldn\'t be applied. Select the text again and retry.');
  };

  return (
    <Dialog
      title="Writing assistant"
      onClose={onClose}
      wide
      footer={
        <>
          <span className="footer-note">
            {selection.text.split(/\s+/).filter(Boolean).length} words selected
          </span>
          <button onClick={onClose}>Close</button>
          {final && <button onClick={() => navigator.clipboard.writeText(final.text)}>Copy</button>}
          <button className="primary" disabled={!final || busy} onClick={replace}>
            Replace text
          </button>
        </>
      }
    >
      <div className="assist-actions">
        {ACTIONS.map((a) => (
          <button key={a.id} title={a.title} className={action === a.id ? 'active' : ''} disabled={busy} onClick={() => start(a.id)}>
            {a.label}
          </button>
        ))}
      </div>
      <div className="assist-custom">
        <input
          placeholder="Or describe what you want, e.g. “make the second sentence more cautious”"
          value={instruction}
          onChange={(e) => setInstruction(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && !busy && start('custom')}
        />
        <button disabled={busy || !instruction.trim()} onClick={() => start('custom')}>
          Apply
        </button>
      </div>

      {error && <AiError message={error} onOpenSettings={onOpenSettings} />}

      {!action && <pre className="diff original">{selection.text}</pre>}
      {action && !final && (
        <pre className="diff streaming">{streamed || <span className="muted">Claude is thinking…</span>}</pre>
      )}
      {final && (
        <>
          <DiffView before={selection.text} after={final.text} />
          {final.warnings.length > 0 && (
            <ul className="assist-warnings">
              {final.warnings.map((w, i) => (
                <li key={i}>⚠ {w}</li>
              ))}
            </ul>
          )}
        </>
      )}
      <p className="hint">
        Shortcut: select text and press <kbd>Ctrl+Shift+A</kbd>. With no selection, the paragraph at the cursor is used. The AI is
        told not to add new findings or citations; still, read the changes before accepting them.
      </p>
    </Dialog>
  );
}
