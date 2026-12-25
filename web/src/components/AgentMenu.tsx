import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api, type AgentInfo, type AgentModel } from '../api';

/** The chosen agent, and the model and effort chosen for each agent ('' = the agent's own default). */
export interface AgentSettings {
  agent: string;
  model: Record<string, string>;
  effort: Record<string, string>;
}

const KEY = 'syntex.agent';

export function loadAgentSettings(): AgentSettings {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? '');
    if (s && typeof s.agent === 'string') return { agent: s.agent, model: s.model ?? {}, effort: s.effort ?? {} };
  } catch {
    /* none saved yet */
  }
  return { agent: 'claude', model: {}, effort: {} };
}

export const saveAgentSettings = (s: AgentSettings) => localStorage.setItem(KEY, JSON.stringify(s));

/** The chosen agent if it's installed, otherwise the first installed one. */
export function currentAgent(agents: AgentInfo[] | null, s: AgentSettings): AgentInfo | null {
  if (!agents) return null;
  return agents.find((a) => a.id === s.agent && a.installed) ?? agents.find((a) => a.installed) ?? agents.find((a) => a.id === s.agent) ?? null;
}

/** The agent the AI assistant uses: the chosen one if SynTeX can talk to it, else the first that it can; null: none installed. */
export function chatAgent(agents: AgentInfo[] | null, s: AgentSettings): AgentInfo | null {
  const usable = (agents ?? []).filter((a) => a.chat && a.installed);
  return usable.find((a) => a.id === s.agent) ?? usable[0] ?? null;
}

/** A model name that already ends in an effort level (Antigravity: `claude-opus-5-5-high`). */
const levelled = (agent: AgentInfo, model: string) => agent.levelInName && agent.efforts.some((l) => model.endsWith(`-${l}`));

/** The effort that goes with the chosen model: none when the model name carries it. */
export function chosenEffort(agent: AgentInfo, s: AgentSettings): string {
  const model = s.model[agent.id] ?? '';
  return agent.efforts.length && !levelled(agent, model) ? (s.effort[agent.id] ?? '') : '';
}

/** "Claude Code · opus · high" */
export function agentLabel(agent: AgentInfo, s: AgentSettings): string {
  return [agent.name, s.model[agent.id], chosenEffort(agent, s)].filter(Boolean).join(' · ');
}

/** Models listed by the agent itself, fetched once per session */
const listed: Record<string, Promise<AgentModel[]>> = {};

interface MenuProps {
  agents: AgentInfo[];
  settings: AgentSettings;
  onChange: (s: AgentSettings) => void;
  onClose: () => void;
  /** The ▾ button the menu opens from */
  anchor: HTMLElement;
}

/** Picks the terminal agent, its model and its effort. */
export function AgentMenu({ agents, settings, onChange, onClose, anchor }: MenuProps) {
  const menu = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ right: number; bottom: number } | null>(null);
  const agent = currentAgent(agents, settings);
  const [models, setModels] = useState<Record<string, AgentModel[] | 'loading'>>({});
  // Typing a model name the agent doesn't list (instead of choosing from the list)
  const [typing, setTyping] = useState(false);

  // Above the button: the panels hide what overflows them
  useLayoutEffect(() => {
    const r = anchor.getBoundingClientRect();
    // … and inside the window when the button is near its left edge
    const widest = window.innerWidth - (menu.current?.offsetWidth ?? 0) - 8;
    setPos({ right: Math.max(8, Math.min(window.innerWidth - r.right, widest)), bottom: window.innerHeight - r.top + 4 });
  }, [anchor]);

  useEffect(() => {
    const down = (e: MouseEvent) => {
      if (!menu.current?.contains(e.target as Node) && !anchor.contains(e.target as Node)) onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('mousedown', down);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('mousedown', down);
      window.removeEventListener('keydown', key);
    };
  }, [anchor, onClose]);

  // Agents that list their own models (Antigravity) are asked once
  useEffect(() => {
    if (!agent?.listsModels || !agent.installed || models[agent.id]) return;
    let live = true;
    const id = agent.id;
    setModels((l) => ({ ...l, [id]: 'loading' }));
    listed[id] ??= api
      .agentModels(id)
      .catch(() => [])
      .then((m) => {
        // No answer (offline, signed out): ask again the next time the menu opens
        if (!m.length) delete listed[id];
        return m;
      });
    void listed[id].then((m) => live && setModels((l) => ({ ...l, [id]: m })));
    return () => {
      live = false;
    };
  }, [agent, models]);

  if (!agent) return null;
  const fetched = Array.isArray(models[agent.id]) ? (models[agent.id] as AgentModel[]) : [];
  const list = fetched.length ? fetched : agent.models;
  const model = settings.model[agent.id] ?? '';
  const effort = settings.effort[agent.id] ?? '';
  const known = list.find((m) => m.id === model);
  // The levels the chosen model takes, when the agent lists them per model
  const efforts = known?.efforts ?? agent.efforts;
  const set = (patch: Partial<AgentSettings>) => onChange({ ...settings, ...patch });
  const setModel = (next: string) => {
    const takes = list.find((m) => m.id === next)?.efforts;
    // A level the new model doesn't take would make the agent ignore the model
    const keep = !takes || takes.includes(effort);
    set({ model: { ...settings.model, [agent.id]: next }, ...(!keep && { effort: { ...settings.effort, [agent.id]: '' } }) });
  };

  return (
    <div className="agent-menu" ref={menu} style={pos ? { right: pos.right, bottom: pos.bottom } : { visibility: 'hidden' }}>
      <label>
        Agent
        <select
          value={agent.id}
          onChange={(e) => {
            setTyping(false);
            set({ agent: e.target.value });
          }}
        >
          {agents.map((a) => (
            <option key={a.id} value={a.id} disabled={!a.installed}>
              {a.name}
              {!a.installed && ' (not installed)'}
            </option>
          ))}
        </select>
      </label>
      <label>
        Model
        {typing ? (
          <input
            autoFocus
            value={model}
            placeholder="Model name, then Enter"
            spellCheck={false}
            onFocus={(e) => e.target.select()}
            onChange={(e) => setModel(e.target.value.trim())}
            onBlur={() => setTyping(false)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
              if (e.key === 'Escape') {
                e.preventDefault();
                setTyping(false);
              }
            }}
          />
        ) : (
          // A list, not a text field with suggestions: those show only the names that match what's in the field
          <select value={model} onChange={(e) => (e.target.value === '\u0000other' ? setTyping(true) : setModel(e.target.value))}>
            <option value="">Agent's default</option>
            {model && !known && <option value={model}>{model}</option>}
            {list.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label && m.label !== m.id ? `${m.label} (${m.id})` : m.id}
              </option>
            ))}
            {models[agent.id] === 'loading' && <option disabled>Loading models…</option>}
            <option value={'\u0000other'}>Another model (type its name)…</option>
          </select>
        )}
      </label>
      {agent.efforts.length > 0 &&
        (levelled(agent, model) ? (
          <p className="muted">The model name already sets the effort level.</p>
        ) : (
          efforts.length > 0 && (
            <label>
              Effort
              <select value={efforts.includes(effort) ? effort : ''} onChange={(e) => set({ effort: { ...settings.effort, [agent.id]: e.target.value } })}>
                <option value="">Agent's default</option>
                {efforts.map((x) => (
                  <option key={x} value={x}>
                    {x}
                  </option>
                ))}
              </select>
            </label>
          )
        ))}
      <p className="muted">
        <code>{agent.name}</code> works in the project folder, from the AI assistant or in the terminal (started from its
        header). It uses your own subscription. Leave a field empty for
        the agent's default.
      </p>
      {agents.some((a) => !a.installed) && (
        <p className="muted">
          Also works with:{' '}
          {agents
            .filter((a) => !a.installed)
            .map((a) => `${a.name} (${a.site})`)
            .join(', ')}
        </p>
      )}
    </div>
  );
}

interface ButtonProps {
  agents: AgentInfo[] | null;
  settings: AgentSettings;
  onChange: (s: AgentSettings) => void;
  /** Starts the chosen agent */
  onRun: () => void;
  /** Tooltip of the run button for an installed agent */
  runTitle: (agent: AgentInfo) => string;
  /** Run button text before the agent's label */
  prefix?: string;
  className?: string;
}

/** ">_ Claude Code · opus · high" with ▾ for the agent, model and effort. */
export function AgentButton({ agents, settings, onChange, onRun, runTitle, prefix = '>_ ', className = '' }: ButtonProps) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const agent = agents ? currentAgent(agents, settings) : null;
  if (!agents || !agent) return null;
  return (
    <span className={`agent-split ${className}`}>
      <button
        className="ai-fix claude-code"
        onClick={onRun}
        disabled={!agent.installed}
        title={
          agent.installed
            ? `${runTitle(agent)} ▾ chooses the agent, model and effort.`
            : `No terminal agent is installed (${agent.name}: ${agent.site})`
        }
      >
        {prefix}
        {agentLabel(agent, settings)}
      </button>
      <button
        className="ai-fix claude-code agent-more"
        onClick={(e) => {
          const b = e.currentTarget;
          setAnchor((m) => (m ? null : b));
        }}
        title="Choose the agent, model and effort"
      >
        ▾
      </button>
      {anchor && <AgentMenu agents={agents} settings={settings} onChange={onChange} onClose={() => setAnchor(null)} anchor={anchor} />}
    </span>
  );
}
