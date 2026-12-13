import { useRef, useState } from 'react';
import type { AgentInfo, CompileResult, Diagnostic } from '../api';
import { AgentMenu, agentLabel, currentAgent, type AgentSettings } from './AgentMenu';

interface Props {
  result: CompileResult | null;
  compiling: boolean;
  onJump: (d: Diagnostic) => void;
  /** Without an argument: all errors and warnings; with one: only that error or warning */
  onAiFix?: (d?: Diagnostic) => void;
  /** Coding agents for the terminal (null: not known yet) */
  agents?: AgentInfo[] | null;
  agentSettings?: AgentSettings;
  onAgentSettings?: (s: AgentSettings) => void;
  /** Opens the chosen agent in the terminal: without an argument with all problems, with one only that problem */
  onAgent?: (d?: Diagnostic) => void;
}

const MIN_HEIGHT = 34; // header only
const DEFAULT_HEIGHT = 170;

export function LogPanel({ result, compiling, onJump, onAiFix, agents, agentSettings, onAgentSettings, onAgent }: Props) {
  const [showRaw, setShowRaw] = useState(false);
  const [agentMenu, setAgentMenu] = useState<HTMLElement | null>(null);
  const agent = agents && agentSettings ? currentAgent(agents, agentSettings) : null;
  const canRunAgent = !!agent?.installed && !!onAgent;
  const [height, setHeight] = useState(() => Number(localStorage.getItem('syntex.logHeight')) || DEFAULT_HEIGHT);
  const lastOpen = useRef(height > MIN_HEIGHT ? height : DEFAULT_HEIGHT);
  const panel = useRef<HTMLDivElement>(null);

  const saveHeight = (h: number) => {
    setHeight(h);
    if (h > MIN_HEIGHT) lastOpen.current = h;
    localStorage.setItem('syntex.logHeight', String(Math.round(h)));
  };

  /** Drag the top edge to resize; the editor keeps at least 80 px. */
  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const pane = panel.current?.parentElement;
    if (!pane) return;
    const startY = e.clientY;
    const startH = panel.current!.getBoundingClientRect().height;
    const max = Math.max(MIN_HEIGHT, pane.getBoundingClientRect().height - 80);
    let h = startH;
    const move = (ev: MouseEvent) => {
      h = Math.min(max, Math.max(MIN_HEIGHT, startH + startY - ev.clientY));
      setHeight(h);
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      document.body.classList.remove('dragging-row');
      saveHeight(h);
    };
    document.body.classList.add('dragging-row');
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  /** Double-click the edge: collapse to the header, or open again. */
  const toggleCollapsed = () => saveHeight(height > MIN_HEIGHT ? MIN_HEIGHT : lastOpen.current);

  const errors = result?.diagnostics.filter((d) => d.severity === 'error') ?? [];
  const warnings = result?.diagnostics.filter((d) => d.severity === 'warning') ?? [];

  let summary = 'Not compiled yet';
  if (compiling) summary = 'Compiling…';
  else if (result) {
    summary = result.ok
      ? `Compiled successfully (${(result.durationMs / 1000).toFixed(1)} s)`
      : `Compile failed: ${errors.length} ${errors.length === 1 ? 'error' : 'errors'}`;
    if (warnings.length) summary += `, ${warnings.length} ${warnings.length === 1 ? 'warning' : 'warnings'}`;
  }

  return (
    <div className="log-panel" ref={panel} style={{ height }}>
      <div
        className="log-resizer"
        onMouseDown={startResize}
        onDoubleClick={toggleCollapsed}
        title="Drag to resize; double-click to collapse or open"
      />
      <div className="log-header">
        <span className={`dot ${compiling ? 'busy' : result ? (result.ok ? 'ok' : 'fail') : ''}`} />
        <span title={summary}>{summary}</span>
        <span className="spacer" />
        {!compiling && errors.length + warnings.length > 0 && onAiFix && (
          <button
            className="ai-fix"
            onClick={() => onAiFix()}
            title="Fix all errors and warnings with AI, one file at a time (errors first). Uses the API key set in AI settings; each request is billed by the provider."
          >
            ✨ Fix all <span className="via">· API key</span>
          </button>
        )}
        {!compiling && errors.length + warnings.length > 0 && onAgent && agent && agentSettings && (
          <span className="agent-split">
            <button
              className="ai-fix claude-code"
              onClick={() => onAgent()}
              disabled={!agent.installed}
              title={
                agent.installed
                  ? `Open ${agent.name} in the terminal with these problems; it edits the files itself (uses your own subscription, no API key). ▾ chooses the agent, model and effort.`
                  : `No coding agent is installed (${agent.name}: ${agent.site}); install one to fix problems with your own subscription`
              }
            >
              &gt;_ {agentLabel(agent, agentSettings)}
            </button>
            <button
              className="ai-fix claude-code agent-more"
              onClick={(e) => {
                const b = e.currentTarget;
                setAgentMenu((m) => (m ? null : b));
              }}
              title="Choose the agent, model and effort"
            >
              ▾
            </button>
          </span>
        )}
        {agentMenu && agents && agentSettings && onAgentSettings && (
          <AgentMenu agents={agents} settings={agentSettings} onChange={onAgentSettings} onClose={() => setAgentMenu(null)} anchor={agentMenu} />
        )}
        {result?.output && (
          <button className="link" onClick={() => setShowRaw((s) => !s)}>
            {showRaw ? 'Show list' : 'Show raw output'}
          </button>
        )}
        <button
          className="link log-toggle"
          onClick={toggleCollapsed}
          title={height > MIN_HEIGHT ? 'Collapse the panel' : 'Open the panel'}
        >
          {height > MIN_HEIGHT ? '▾' : '▴'}
        </button>
      </div>
      <div className="log-body">
        {showRaw ? (
          <pre className="raw">{result?.output}</pre>
        ) : (
          <ul>
            {[...errors, ...warnings].map((d, i) => (
              <li key={i} className={d.severity} onClick={() => onJump(d)}>
                <span className="badge">{d.severity === 'error' ? 'Error' : 'Warning'}</span>
                {d.file && (
                  <span className="loc">
                    {d.file}
                    {d.line !== null && `:${d.line}`}
                  </span>
                )}
                <span className="msg">{d.message}</span>
                {onAiFix && !compiling && (
                  <button
                    className="row-ai-fix"
                    title={`Fix this ${d.severity} with AI. Uses the API key set in AI settings; each request is billed by the provider.`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onAiFix(d);
                    }}
                  >
                    ✨ Fix <span className="via">· API</span>
                  </button>
                )}
                {canRunAgent && !compiling && (
                  <button
                    className="row-ai-fix row-claude"
                    title={`Open ${agent!.name} in the terminal with only this ${d.severity}; it edits the files itself (your own subscription, no API key)`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onAgent!(d);
                    }}
                  >
                    &gt;_ {agent!.short}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
