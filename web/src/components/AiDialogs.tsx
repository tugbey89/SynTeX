import { useEffect, useRef, useState, type ReactNode } from 'react';
import { diffWords } from '../../../shared/diff.ts';
import { api, type AiProvider, type AiSource, type AiStatus, type AiTask, type Diagnostic, type FixEdit, type RewriteAction } from '../api';
import { Dialog, useAsyncAction } from './Dialog';
import type { TextSelection } from './Editor';
import { keys } from '../lib/platform';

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

const NEEDS_SETTINGS = /API not connected|Invalid API key|doesn't know this model/;

function AiError({ message, onOpenSettings }: { message: string; onOpenSettings: () => void }) {
  return (
    <div className="form-error">
      {message}
      {NEEDS_SETTINGS.test(message) && (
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

// --- Settings ---------------------------------------------------------------

type Sources = Record<AiProvider, AiSource>;

const PROVIDERS: {
  id: AiProvider;
  name: string;
  company: string;
  placeholder: string;
  env: string;
  hint: ReactNode;
}[] = [
  {
    id: 'anthropic',
    name: 'Claude',
    company: 'Anthropic',
    placeholder: 'sk-ant-…',
    env: 'ANTHROPIC_API_KEY',
    hint: (
      <>
        Easiest: run <code>ant auth login</code> in a terminal and sign in with your Claude Console account; no key needed.
      </>
    ),
  },
  {
    id: 'openai',
    name: 'OpenAI',
    company: 'OpenAI',
    placeholder: 'sk-…',
    env: 'OPENAI_API_KEY',
    hint: <>Create a key at platform.openai.com → API keys.</>,
  },
  {
    id: 'gemini',
    name: 'Gemini',
    company: 'Google',
    placeholder: 'AIza…',
    env: 'GEMINI_API_KEY',
    hint: (
      <>
        Create a key in Google AI Studio → Get API key. Some models (marked “free tier” below) are free while the key's
        Google Cloud project has no billing; then Google uses what you send, such as your paper's text, to improve its
        products, and daily limits apply.
      </>
    ),
  },
];

function sourceText(p: (typeof PROVIDERS)[number], src: Exclude<AiSource, null>) {
  if (src === 'settings') return 'Using the key saved in SynTeX settings.';
  if (src === 'profile') return 'Using the session created with `ant auth login`.';
  return `Using the ${p.env} environment variable.`;
}

function ProviderKey({
  p,
  source,
  onSaved,
}: {
  p: (typeof PROVIDERS)[number];
  source: AiSource | undefined;
  onSaved: (s: Sources) => void;
}) {
  const [key, setKey] = useState('');
  const { busy, error, run } = useAsyncAction();
  const save = (k: string | null) =>
    run(async () => {
      const r = await api.aiSetKey(p.id, k);
      setKey('');
      onSaved(r.providers);
    });
  return (
    <section className="provider-key">
      <h4 className="settings-h">
        {p.name} <span className="muted">({p.company})</span>{' '}
        <span className={source ? 'ok-text' : 'muted'}>
          {source === undefined ? '' : source ? `✓ ${sourceText(p, source)}` : '· not connected'}
        </span>
      </h4>
      <p className="hint">
        {p.hint} Or set the <code>{p.env}</code> environment variable, or paste a key here.
      </p>
      <div className="key-row">
        <input
          type="password"
          autoComplete="off"
          aria-label={`${p.name} API key`}
          placeholder={p.placeholder}
          value={key}
          onChange={(e) => setKey(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && key.trim() && save(key)}
        />
        <button className="primary" disabled={busy || !key.trim()} onClick={() => save(key)}>
          {busy && key.trim() ? 'Checking…' : 'Save'}
        </button>
        {source === 'settings' && (
          <button className="danger-text" disabled={busy} onClick={() => save(null)}>
            Delete
          </button>
        )}
      </div>
      {error && <p className="form-error">{error}</p>}
    </section>
  );
}

export function AiSettingsDialog({ onChanged, onClose }: { onChanged: (s: Sources) => void; onClose: () => void }) {
  const [status, setStatus] = useState<AiStatus | null>(null);
  const models = useAsyncAction();

  useEffect(() => {
    api.aiStatus().then(setStatus);
  }, []);

  const chooseModel = (task: AiTask, id: string) =>
    models.run(async () => {
      const r = await api.aiSetModels({ [task]: id });
      setStatus((s) => (s ? { ...s, models: r.models as AiStatus['models'] } : s));
    });

  const saved = (providers: Sources) => {
    setStatus((s) => (s ? { ...s, providers } : s));
    onChanged(providers);
  };

  return (
    <Dialog title="AI settings" onClose={onClose} footer={<button onClick={onClose}>Close</button>}>
      <p className="hint">
        Connect one or more providers, then choose a model for each task. Keys are stored only on this computer, in{' '}
        <code>~/.config/syntex/settings.json</code> (readable only by you), and are never sent back to the browser. AI
        requests send the selected text or paper content to the provider of the chosen model; usage is billed to your API
        account there.
      </p>
      {PROVIDERS.map((p) => (
        <ProviderKey key={p.id} p={p} source={status ? status.providers[p.id] : undefined} onSaved={saved} />
      ))}

      {status && (
        <>
          <h4 className="settings-h">Models</h4>
          <p className="hint">Choose a model for each task. Prices are per million tokens (input / output).</p>
          <div className="model-grid">
            {TASKS.map((t) => {
              const current = status.catalog.find((m) => m.id === status.models[t.id]);
              const connected = current ? !!status.providers[current.provider] : true;
              return (
                <label key={t.id} className="field">
                  <span>
                    {t.label} <span className="muted">— {t.hint}</span>
                  </span>
                  <select value={status.models[t.id]} disabled={models.busy} onChange={(e) => chooseModel(t.id, e.target.value)}>
                    {PROVIDERS.map((p) => (
                      <optgroup key={p.id} label={`${p.name}${status.providers[p.id] ? '' : ' (not connected)'}`}>
                        {status.catalog
                          .filter((m) => m.provider === p.id)
                          .map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.name} ({m.price}){m.freeTier ? ' · free tier' : ''}
                              {m.id === status.defaultModel ? ' · default' : ''}
                            </option>
                          ))}
                      </optgroup>
                    ))}
                  </select>
                  {current && <span className="model-note">{current.note}</span>}
                  {current?.freeTier && (
                    <span className="model-note free-tier-note">
                      Free tier: free without billing, within daily limits, but Google uses what you send (your paper's
                      text) to improve its products. With billing on, the price above applies and your text isn't used.
                    </span>
                  )}
                  {!connected && current && (
                    <span className="form-error">
                      {PROVIDERS.find((p) => p.id === current.provider)?.name} isn't connected; add its API key above.
                    </span>
                  )}
                </label>
              );
            })}
          </div>
          {models.error && <p className="form-error">{models.error}</p>}
        </>
      )}
    </Dialog>
  );
}

const TASKS: { id: AiTask; label: string; hint: string }[] = [
  { id: 'fix', label: 'Fixing errors and warnings', hint: 'reads the file and the compiler log' },
  { id: 'rewrite', label: 'Writing assistant', hint: 'polish, grammar, shorten, translate' },
  { id: 'review', label: 'Journal review', hint: 'reads the whole paper' },
];

// --- Compile error fix --------------------------------------------------------------

export interface FixRequest {
  path: string;
  content: string;
  diagnostics: Diagnostic[];
  log?: string;
}

interface FixProps {
  request: FixRequest;
  /** Other files that also have problems (Fix all handles one file at a time) */
  otherFiles?: string[];
  onApply: (path: string, edits: FixEdit[]) => boolean;
  onOpenSettings: () => void;
  onClose: () => void;
}

export function FixDialog({ request, otherFiles = [], onApply, onOpenSettings, onClose }: FixProps) {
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

  const problems = request.diagnostics;
  const onlyWarnings = problems.every((d) => d.severity === 'warning');
  const many = problems.length > 1;
  const title = many
    ? `Fix ${problems.length} problems in ${request.path} with AI`
    : onlyWarnings ? 'Fix warning with AI' : 'Fix compile error with AI';

  return (
    <Dialog
      title={title}
      onClose={onClose}
      wide
      footer={
        <>
          <span className="footer-note">{keys('The change is applied in the editor; undo with Ctrl+Z, or save and compile with Ctrl+S.')}</span>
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
        {problems.map((d, i) => (
          <li key={i} className={d.severity}>
            <span className="loc">
              {d.file ?? request.path}
              {d.line != null && `:${d.line}`}
            </span>{' '}
            {d.message}
          </li>
        ))}
      </ul>
      {otherFiles.length > 0 && (
        <p className="muted">
          Also with problems: {otherFiles.join(', ')}. After applying, compile again and use Fix all for the next file.
        </p>
      )}
      {busy && (
        <p className="muted ai-busy">
          {many ? 'AI is looking at the problems…' : onlyWarnings ? 'AI is looking at the warning…' : 'AI is looking at the error…'}
        </p>
      )}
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
        <pre className="diff streaming">{streamed || <span className="muted">AI is thinking…</span>}</pre>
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
        Shortcut: select text and press <kbd>{keys('Ctrl+Shift+A')}</kbd>. With no selection, the paragraph at the cursor is used. The AI is
        told not to add new findings or citations; still, read the changes before accepting them.
      </p>
    </Dialog>
  );
}
