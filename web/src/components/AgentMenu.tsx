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

/** "Claude Code · opus · high" */
export function agentLabel(agent: AgentInfo, s: AgentSettings): string {
  return [agent.name, s.model[agent.id], agent.efforts.length ? s.effort[agent.id] : ''].filter(Boolean).join(' · ');
}

interface Props {
  agents: AgentInfo[];
  settings: AgentSettings;
  onChange: (s: AgentSettings) => void;
  onClose: () => void;
  /** The ▾ button the menu opens from */
  anchor: HTMLElement;
}

/** Picks the agent that fixes compile problems in the terminal, its model and its effort. */
export function AgentMenu({ agents, settings, onChange, onClose, anchor }: Props) {
  const menu = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ right: number; bottom: number } | null>(null);
  const agent = currentAgent(agents, settings);
  const [listed, setListed] = useState<Record<string, AgentModel[] | 'loading'>>({});

  // Above the button: the log panel hides what overflows it
  useLayoutEffect(() => {
    const r = anchor.getBoundingClientRect();
    setPos({ right: Math.max(8, window.innerWidth - r.right), bottom: window.innerHeight - r.top + 4 });
  }, [anchor]);

  useEffect(() => {
    const down = (e: MouseEvent) => {
      if (!menu.current?.contains(e.target as Node) && !anchor.contains(e.target as Node)) onClose();
    };
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('mousedown', down);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('mousedown', down);
      window.removeEventListener('keydown', key);
    };
  }, [anchor, onClose]);

  // Agents that list their own models (Antigravity) are asked once
  useEffect(() => {
    if (!agent?.listsModels || !agent.installed || listed[agent.id]) return;
    const id = agent.id;
    setListed((l) => ({ ...l, [id]: 'loading' }));
    api
      .agentModels(id)
      .then((models) => setListed((l) => ({ ...l, [id]: models })))
      .catch(() => setListed((l) => ({ ...l, [id]: [] })));
  }, [agent, listed]);

  if (!agent) return null;
  const models = Array.isArray(listed[agent.id]) ? (listed[agent.id] as AgentModel[]) : agent.models;
  const model = settings.model[agent.id] ?? '';
  const effort = settings.effort[agent.id] ?? '';
  const set = (patch: Partial<AgentSettings>) => onChange({ ...settings, ...patch });

  return (
    <div className="agent-menu" ref={menu} style={pos ? { right: pos.right, bottom: pos.bottom } : { visibility: 'hidden' }}>
      <label>
        Agent
        <select value={agent.id} onChange={(e) => set({ agent: e.target.value })}>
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
        <input
          list={`agent-models-${agent.id}`}
          value={model}
          placeholder={listed[agent.id] === 'loading' ? 'Loading models…' : "Agent's default"}
          spellCheck={false}
          onChange={(e) => set({ model: { ...settings.model, [agent.id]: e.target.value.trim() } })}
        />
        <datalist id={`agent-models-${agent.id}`}>
          {models.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </datalist>
      </label>
      {agent.efforts.length > 0 && (
        <label>
          Effort
          <select value={effort} onChange={(e) => set({ effort: { ...settings.effort, [agent.id]: e.target.value } })}>
            <option value="">Agent's default</option>
            {agent.efforts.map((x) => (
              <option key={x} value={x}>
                {x}
              </option>
            ))}
          </select>
        </label>
      )}
      <p className="muted">
        Runs <code>{agent.name}</code> in the terminal with the problems as its first message; it edits the files itself and
        uses your own subscription. Leave a field empty for the agent's default.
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
