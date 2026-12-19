import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { diffWords } from '../../../shared/diff.ts';
import { api, type AgentInfo, type AgentModel, type AiProvider, type AiRoute, type AiSlot, type AiSource, type AiStatus, type Diagnostic, type FixEdit, type RewriteAction } from '../api';
import { Dialog, useAsyncAction } from './Dialog';
import type { TextSelection } from './Editor';
import { setPdfTranslate, usePdfTranslate } from '../lib/pdfTranslate';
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

export function AiError({ message, onOpenSettings }: { message: string; onOpenSettings: () => void }) {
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
  const [agents, setAgents] = useState<AgentInfo[]>([]);
  const routes = useAsyncAction();
  const pdfTranslate = usePdfTranslate();

  useEffect(() => {
    api.aiStatus().then(setStatus);
    api.agents().then(setAgents).catch(() => {});
  }, []);

  const setRoute = (slot: AiSlot, route: AiRoute) =>
    routes.run(async () => {
      setStatus((s) => (s ? { ...s, routes: { ...s.routes, [slot]: route } } : s));
      const r = await api.aiSetRoute(slot, route);
      setStatus((s) => (s ? { ...s, routes: r.routes } : s));
    });

  const saved = (providers: Sources) => {
    setStatus((s) => (s ? { ...s, providers } : s));
    onChanged(providers);
  };

  return (
    <Dialog title="AI settings" onClose={onClose} footer={<button onClick={onClose}>Close</button>}>
      <p className="hint">
        Connect one or more providers, then choose a model for each task. Keys are stored only on this computer, in{' '}
        <code>{status?.settingsFile ?? 'settings.json'}</code> (readable only by you), and are never sent back to the browser. AI
        requests send the selected text or paper content to the provider of the chosen model; usage is billed to your API
        account there.
      </p>
      {PROVIDERS.map((p) => (
        <ProviderKey key={p.id} p={p} source={status ? status.providers[p.id] : undefined} onSaved={saved} />
      ))}

      {status && (
        <>
          <h4 className="settings-h">What each AI option uses</h4>
          <p className="hint">
            For each option, an <b>API model</b> (billed per use to the API key above; prices per million tokens, input /
            output) or an <b>agent on this computer</b> (Claude Code, Antigravity …), which runs with that agent's own sign-in
            and subscription, needs no API key, and is usually slower.
          </p>
          <div className="route-grid">
            {SLOTS.map((t, i) => (
              <Fragment key={t.id}>
                {(i === 0 || SLOTS[i - 1].group !== t.group) && <div className="route-group">{t.group}</div>}
                <RouteRow slot={t} route={status.routes[t.id]} status={status} agents={agents} onChange={(r) => setRoute(t.id, r)} />
              </Fragment>
            ))}
          </div>
          {routes.error && <p className="form-error">{routes.error}</p>}
        </>
      )}

      <h4 className="settings-h">PDF translation</h4>
      <label className="check">
        <input type="checkbox" checked={pdfTranslate} onChange={(e) => setPdfTranslate(e.target.checked)} />
        <span>
          <b>Translate text on the PDF into Turkish</b>: drag over a passage, or {keys('Alt+double-click')} a word. When off,
          dragging over the PDF does nothing and a double-click always jumps to the source line.
        </span>
      </label>
    </Dialog>
  );
}

const SLOTS: { id: AiSlot; label: string; group: string }[] = [
  { id: 'polish', label: 'Academic tone', group: 'Writing assistant (right-click or Ctrl+Shift+A)' },
  { id: 'grammar', label: 'Fix grammar', group: 'Writing assistant (right-click or Ctrl+Shift+A)' },
  { id: 'shorten', label: 'Shorten', group: 'Writing assistant (right-click or Ctrl+Shift+A)' },
  { id: 'translate', label: 'Translate to English', group: 'Writing assistant (right-click or Ctrl+Shift+A)' },
  { id: 'custom', label: 'Your own instruction', group: 'Writing assistant (right-click or Ctrl+Shift+A)' },
  { id: 'ask', label: 'Questions about the project', group: 'Writing assistant (right-click or Ctrl+Shift+A)' },
  { id: 'fix', label: 'Fix compile errors and warnings', group: 'Other' },
  { id: 'review', label: 'Journal review (reads the whole paper)', group: 'Other' },
];

/** Models an agent lists itself (Antigravity), fetched once per session */
const agentModelLists: Record<string, Promise<AgentModel[]>> = {};
function useAgentModels(agent: AgentInfo | undefined): AgentModel[] {
  const [list, setList] = useState<AgentModel[]>(agent?.models ?? []);
  useEffect(() => {
    if (!agent) return;
    setList(agent.models);
    if (!agent.listsModels || !agent.installed) return;
    agentModelLists[agent.id] ??= api.agentModels(agent.id).catch(() => {
      delete agentModelLists[agent.id];
      return agent.models;
    });
    let live = true;
    void agentModelLists[agent.id].then((m) => live && setList(m));
    return () => {
      live = false;
    };
  }, [agent]);
  return list;
}

/** "Claude Haiku 5.5 (API)" / "Antigravity · gemini-4-hydrogen · medium" */
export function routeLabel(route: AiRoute | undefined, status: AiStatus | null, agents?: AgentInfo[] | null): string {
  if (!route) return '';
  if (route.via === 'api') return `${status?.catalog.find((m) => m.id === route.model)?.name ?? route.model} (API)`;
  const name = agents?.find((a) => a.id === route.agent)?.name ?? route.agent;
  return [name, route.model, route.effort].filter(Boolean).join(' · ');
}

function RouteRow({ slot, route, status, agents, onChange }: {
  slot: (typeof SLOTS)[number];
  route: AiRoute;
  status: AiStatus;
  agents: AgentInfo[];
  onChange: (r: AiRoute) => void;
}) {
  const agent = route.via === 'agent' ? agents.find((a) => a.id === route.agent) : undefined;
  const models = useAgentModels(agent);
  const saved = route.via === 'agent' ? (route.model ?? '') : '';
  const [model, setModel] = useState(saved);
  // Typing a model name the agent doesn't list (instead of choosing from the list)
  const [typing, setTyping] = useState(false);
  useEffect(() => setModel(saved), [saved]);
  const current = route.via === 'api' ? status.catalog.find((m) => m.id === route.model) : undefined;
  const known = models.find((m) => m.id === saved);
  // Levels the chosen model takes (agents that list them per model), else the agent's own
  const efforts = known?.efforts ?? agent?.efforts ?? [];
  const value = route.via === 'api' ? `api:${route.model}` : `agent:${route.agent}`;

  const choose = (v: string) => {
    const [via, id] = [v.slice(0, v.indexOf(':')), v.slice(v.indexOf(':') + 1)];
    onChange(via === 'api' ? { via: 'api', model: id } : { via: 'agent', agent: id });
  };
  const saveModel = (next: string) => {
    if (route.via !== 'agent' || next === (route.model ?? '')) return;
    const takes = models.find((m) => m.id === next)?.efforts;
    // A level the new model doesn't take would make the agent ignore the model
    const effort = route.effort && (!takes || takes.includes(route.effort)) ? route.effort : undefined;
    onChange({ via: 'agent', agent: route.agent, ...(next && { model: next }), ...(effort && { effort }) });
  };

  return (
    <div className="route-row">
      <span className="route-label">{slot.label}</span>
      <div className="route-controls">
        <select value={value} onChange={(e) => choose(e.target.value)}>
          {PROVIDERS.map((p) => (
            <optgroup key={p.id} label={`${p.name} API${status.providers[p.id] ? '' : ' (no key yet)'}`}>
              {status.catalog
                .filter((m) => m.provider === p.id)
                .map((m) => (
                  <option key={m.id} value={`api:${m.id}`}>
                    {m.name} ({m.price}){m.freeTier ? ' · free tier' : ''}
                  </option>
                ))}
            </optgroup>
          ))}
          <optgroup label="Agent on this computer (its own sign-in)">
            {agents.map((a) => (
              <option key={a.id} value={`agent:${a.id}`} disabled={!a.installed}>
                {a.name}
                {!a.installed && ' (not installed)'}
              </option>
            ))}
          </optgroup>
        </select>
        {agent && (
          <>
            {typing ? (
              <input
                className="route-model"
                autoFocus
                value={model}
                placeholder="Model name, then Enter"
                spellCheck={false}
                onChange={(e) => setModel(e.target.value)}
                onBlur={() => {
                  saveModel(model.trim());
                  setTyping(false);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur();
                  if (e.key === 'Escape') {
                    setModel(saved);
                    setTyping(false);
                  }
                }}
              />
            ) : (
              // A list, not a text field with suggestions: those show only the names that match what's in the field
              <select
                className="route-model"
                value={saved}
                onChange={(e) => (e.target.value === '\u0000other' ? setTyping(true) : saveModel(e.target.value))}
              >
                <option value="">{agent.name}'s default model</option>
                {saved && !models.some((m) => m.id === saved) && <option value={saved}>{saved}</option>}
                {models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label && m.label !== m.id ? `${m.label} (${m.id})` : m.id}
                  </option>
                ))}
                <option value={'\u0000other'}>Another model (type its name)…</option>
              </select>
            )}
            {efforts.length > 0 && (
              <select
                className="route-effort"
                title="Effort (reasoning depth)"
                value={route.via === 'agent' ? (route.effort ?? '') : ''}
                onChange={(e) =>
                  route.via === 'agent' &&
                  onChange({ via: 'agent', agent: route.agent, ...(route.model && { model: route.model }), ...(e.target.value && { effort: e.target.value }) })
                }
              >
                <option value="">default effort</option>
                {efforts.map((l) => (
                  <option key={l} value={l}>
                    {l}
                  </option>
                ))}
              </select>
            )}
          </>
        )}
      </div>
      {current && !status.providers[current.provider] && (
        <span className="form-error">{PROVIDERS.find((p) => p.id === current.provider)?.name} has no API key yet; add it above.</span>
      )}
    </div>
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

export type AssistTab = 'edit' | 'ask' | 'agent';
/** Opens another tab of the assistant; a missing one can't be opened now */
export type AssistNav = Partial<Record<AssistTab, () => void>>;

const ASSIST_TABS: { id: AssistTab; label: string; title: string }[] = [
  { id: 'edit', label: 'Edit text', title: 'Rewrite the selected text; nothing else changes' },
  { id: 'ask', label: 'Ask about the project', title: 'Questions about the files; nothing changes' },
  { id: 'agent', label: 'Change the project', title: 'Have an agent work on the files: several places, several files, new files' },
];

/** The AI assistant's tabs: the selected text, questions about the project, and work on its files. */
export function AssistTabs({ tab, nav }: { tab: AssistTab; nav: AssistNav }) {
  return (
    <div className="assist-tabs" role="tablist">
      {ASSIST_TABS.map((t) => (
        <button
          key={t.id}
          role="tab"
          aria-selected={t.id === tab}
          disabled={t.id !== tab && !nav[t.id]}
          title={t.id === 'edit' && tab !== 'edit' && !nav.edit ? 'Select some text in the editor first (or put the cursor inside a paragraph)' : t.title}
          onClick={t.id === tab ? undefined : nav[t.id]}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

interface AssistProps {
  selection: TextSelection;
  /** The project and file of the selection: a custom instruction can then refer to other files */
  project?: string;
  file?: string;
  /** Start this action right away (from the editor's right-click menu) */
  initialAction?: RewriteAction;
  /** Put the cursor in the "describe what you want" box */
  focusInstruction?: boolean;
  onReplace: (sel: TextSelection, text: string) => boolean;
  nav: AssistNav;
  onOpenSettings: () => void;
  onClose: () => void;
}

export function AssistDialog({ selection, project, file, initialAction, focusInstruction, onReplace, nav, onOpenSettings, onClose }: AssistProps) {
  const [action, setAction] = useState<RewriteAction | null>(null);
  const [instruction, setInstruction] = useState('');
  const [streamed, setStreamed] = useState('');
  const [final, setFinal] = useState<{ text: string; warnings: string[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The AI's reason when it says the task can't be done */
  const [cannot, setCannot] = useState<string | null>(null);
  /** Project files the AI was given */
  const [context, setContext] = useState<{ included: string[]; omitted: string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const abort = useRef<AbortController | null>(null);
  // What each action uses (API model or agent), to say so while it works
  const [routing, setRouting] = useState<{ status: AiStatus; agents: AgentInfo[] } | null>(null);

  useEffect(() => () => abort.current?.abort(), []);
  useEffect(() => {
    Promise.all([api.aiStatus(), api.agents().catch(() => [] as AgentInfo[])])
      .then(([status, agents]) => setRouting({ status, agents }))
      .catch(() => {});
  }, []);
  const via = action && routing ? routeLabel(routing.status.routes[action], routing.status, routing.agents) : '';

  const start = async (a: RewriteAction) => {
    if (a === 'custom' && !instruction.trim()) return;
    abort.current?.abort();
    const ctrl = new AbortController();
    abort.current = ctrl;
    setAction(a);
    setStreamed('');
    setFinal(null);
    setError(null);
    setCannot(null);
    setContext(null);
    setBusy(true);
    try {
      const events = api.aiRewrite(
        {
          text: selection.text,
          action: a,
          instruction: a === 'custom' ? instruction : undefined,
          before: selection.before,
          after: selection.after,
          project,
          file,
        },
        ctrl.signal,
      );
      for await (const ev of events) {
        if (ev.t === 'delta') setStreamed((s) => s + ev.text);
        else if (ev.t === 'context') setContext({ included: ev.included, omitted: ev.omitted });
        else if (ev.t === 'done') setFinal({ text: ev.text, warnings: ev.warnings });
        else if (ev.t === 'cannot') {
          setStreamed('');
          setCannot(ev.message);
        }
        else if (ev.t === 'error') setError(ev.message);
      }
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setError((e as Error).message);
    } finally {
      if (abort.current === ctrl) setBusy(false);
    }
  };

  useEffect(() => {
    if (initialAction) void start(initialAction);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const replace = () => {
    if (!final) return;
    if (onReplace(selection, final.text)) onClose();
    else setError('The selected text changed in the meantime, so the edit couldn\'t be applied. Select the text again and retry.');
  };

  return (
    <Dialog
      title="AI assistant"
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
      <AssistTabs tab="edit" nav={nav} />
      <div className="assist-actions">
        {ACTIONS.map((a) => (
          <button key={a.id} title={a.title} className={action === a.id ? 'active' : ''} disabled={busy} onClick={() => start(a.id)}>
            {a.label}
          </button>
        ))}
      </div>
      <div className="assist-custom">
        <input
          autoFocus={focusInstruction}
          placeholder="Or describe what you want, e.g. “make the second sentence more cautious”"
          value={instruction}
          onChange={(e) => setInstruction(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && !busy && start('custom')}
        />
        <button disabled={busy || !instruction.trim()} onClick={() => start('custom')}>
          Apply
        </button>
      </div>

      {via && (
        <p className="assist-via">
          {ACTIONS.find((a) => a.id === action)?.label ?? 'Your instruction'} uses <b>{via}</b>{' '}
          <button className="link" onClick={onOpenSettings}>
            change
          </button>
        </p>
      )}
      {context && context.included.length > 0 && (
        <p className="assist-context" title={context.omitted.length ? `Not included: ${context.omitted.join(', ')}` : undefined}>
          The AI also read: {context.included.join(', ')}
          {context.omitted.length > 0 && <span className="muted"> (+{context.omitted.length} other {context.omitted.length === 1 ? 'file' : 'files'} by name only)</span>}
        </p>
      )}
      {error && <AiError message={error} onOpenSettings={onOpenSettings} />}
      {cannot && (
        <p className="assist-cannot">
          <b>The AI didn't make a change:</b> {cannot}
        </p>
      )}

      {!action && <pre className="diff original">{selection.text}</pre>}
      {action && !final && !cannot && (
        <pre className="diff streaming">{streamed || <span className="muted">{via ? `${via} is working…` : 'AI is thinking…'}</span>}</pre>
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
        Shortcut: select text and press <kbd>{keys('Ctrl+Shift+A')}</kbd>. With no selection, the paragraph at the cursor is used. With your
        own instruction, the AI also reads the project's .tex files and any file you name (e.g. “add the authors from CxNy.tex”); it only
        changes the selected text. It is told not to add new findings or citations; still, read the changes before accepting them.
      </p>
    </Dialog>
  );
}
