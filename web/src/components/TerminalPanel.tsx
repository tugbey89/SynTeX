import { useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import type { AgentInfo } from '../api';
import { AgentButton, type AgentSettings } from './AgentMenu';
import { IS_MAC } from '../lib/platform';
import { THEME_EVENT, terminalTheme } from '../lib/theme';

/** Starts a coding agent in a new shell, with a request about selected text or on its own. */
export interface AgentRequest {
  /** New id = new request */
  id: number;
  /** claude, agy, gemini or codex */
  agent: string;
  /** Empty: the agent's own default */
  model?: string;
  effort?: string;
  /** Text selected in the editor and what to do with it; without, the agent starts on its own */
  task?: { file: string; fromLine: number; toLine: number; text: string; instruction: string; main?: string };
}

interface Props {
  project: string;
  /** Folder the shell starts in, shown in the header */
  folder?: string;
  /** Hidden panels keep their shell running */
  visible: boolean;
  agent?: AgentRequest | null;
  /** For the header's agent button */
  agents?: AgentInfo[] | null;
  agentSettings?: AgentSettings;
  onAgentSettings?: (s: AgentSettings) => void;
  /** Starts the chosen agent in a new shell */
  onStartAgent?: () => void;
  onHide: () => void;
  /** Ends the shell and hides the panel */
  onClose: () => void;
}

const MIN_HEIGHT = 80;
const DEFAULT_HEIGHT = 240;


/** Toggles the terminal: Ctrl+` (as in most editors). */
export const isTerminalShortcut = (e: KeyboardEvent) => e.ctrlKey && !e.shiftKey && !e.altKey && (e.key === '`' || e.code === 'Backquote');

/**
 * A shell in the project's folder, docked at the bottom of the window. The shell runs on the
 * SynTeX server (node-pty) and talks to this xterm.js view over a WebSocket.
 */
export function TerminalPanel({ project, folder, visible, agent, agents, agentSettings, onAgentSettings, onStartAgent, onHide, onClose }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const term = useRef<Terminal | null>(null);
  const fit = useRef<FitAddon | null>(null);
  const socket = useRef<WebSocket | null>(null);
  const [height, setHeight] = useState(() => Number(localStorage.getItem('syntex.terminalHeight')) || DEFAULT_HEIGHT);
  const [ended, setEnded] = useState(false);
  const [session, setSession] = useState(0);
  const endedRef = useRef(false);
  /** The last agent request already started, so a restart opens a plain shell */
  const agentDone = useRef(0);

  // One xterm view for the panel's lifetime
  useEffect(() => {
    const t = new Terminal({
      fontFamily: "ui-monospace, 'Cascadia Mono', 'DejaVu Sans Mono', Consolas, monospace",
      fontSize: 13,
      cursorBlink: true,
      scrollback: 5000,
      theme: terminalTheme(),
    });
    const f = new FitAddon();
    t.loadAddon(f);
    t.open(host.current!);
    const retheme = () => (t.options.theme = terminalTheme());
    window.addEventListener(THEME_EVENT, retheme);
    t.attachCustomKeyEventHandler((e) => {
      if (e.type !== 'keydown') return true;
      // Leave these to the app: toggle terminal, save and compile (also keeps ^S from freezing output)
      if (isTerminalShortcut(e)) return false;
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 's') return false;
      // Copy: Ctrl+Shift+C, or Ctrl+C while text is selected (otherwise Ctrl+C interrupts).
      // On a Mac ⌘C copies (through the Edit menu) and Ctrl+C always interrupts, as in Terminal.
      const copy = !IS_MAC && e.ctrlKey && e.key.toLowerCase() === 'c' && (e.shiftKey || t.hasSelection());
      if (copy) {
        if (t.hasSelection()) void navigator.clipboard?.writeText(t.getSelection());
        t.clearSelection();
        e.preventDefault();
        return false;
      }
      // Paste: let the browser fire its paste event, which xterm handles
      if (!IS_MAC && e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'v') return false;
      // After the shell has ended, Enter starts a new one
      if (endedRef.current && e.key === 'Enter') {
        setSession((n) => n + 1);
        return false;
      }
      return true;
    });
    t.onData((data) => {
      const ws = socket.current;
      if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'input', data }));
    });
    t.onResize(({ cols, rows }) => {
      const ws = socket.current;
      if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'resize', cols, rows }));
    });
    term.current = t;
    fit.current = f;
    const ro = new ResizeObserver(() => {
      if (host.current && host.current.offsetHeight > 0) {
        try {
          f.fit();
        } catch {
          /* not laid out yet */
        }
      }
    });
    ro.observe(host.current!);
    return () => {
      ro.disconnect();
      window.removeEventListener(THEME_EVENT, retheme);
      t.dispose();
      term.current = null;
    };
  }, []);

  // A shell per project (and per restart)
  useEffect(() => {
    const t = term.current;
    if (!t) return;
    try {
      fit.current?.fit();
    } catch {
      /* hidden */
    }
    endedRef.current = false;
    setEnded(false);
    t.reset();
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const url = `${proto}://${location.host}/api/projects/${encodeURIComponent(project)}/terminal`;
    const ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    socket.current = ws;
    const withAgent = agent && agent.id !== agentDone.current ? agent : null;
    ws.onopen = () => {
      if (socket.current !== ws) return;
      if (withAgent) agentDone.current = withAgent.id;
      ws.send(
        JSON.stringify({
          type: 'start',
          cols: t.cols,
          rows: t.rows,
          ...(withAgent && {
            agent: {
              id: withAgent.agent,
              model: withAgent.model || undefined,
              effort: withAgent.effort || undefined,
              task: withAgent.task,
            },
          }),
        }),
      );
    };
    ws.onmessage = (e) => {
      if (socket.current !== ws) return;
      t.write(typeof e.data === 'string' ? e.data : new Uint8Array(e.data as ArrayBuffer));
    };
    ws.onclose = (e) => {
      if (socket.current !== ws) return;
      const why = e.code === 1000 ? `shell ${e.reason || 'exited'}` : `connection closed${e.reason ? `: ${e.reason}` : ''}`;
      t.write(`\r\n\x1b[90m[${why}. Press Enter to start a new shell.]\x1b[0m\r\n`);
      endedRef.current = true;
      setEnded(true);
    };
    return () => {
      socket.current = null;
      ws.onopen = ws.onmessage = ws.onclose = null;
      ws.close();
    };
    // A new agent request starts a new shell
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project, session, agent?.id]);

  // Focus and fit when shown
  useEffect(() => {
    if (!visible) return;
    const raf = requestAnimationFrame(() => {
      try {
        fit.current?.fit();
      } catch {
        /* not laid out yet */
      }
      term.current?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [visible]);

  const dragCleanup = useRef<(() => void) | null>(null);
  useEffect(() => () => dragCleanup.current?.(), []);

  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = panel.current!.getBoundingClientRect().height;
    // Leave the editor (above it in the TeX column) at least 160 px
    const max = Math.max(MIN_HEIGHT, (panel.current!.parentElement?.getBoundingClientRect().height ?? 600) - 160 - 50);
    let h = startH;
    const move = (ev: MouseEvent) => {
      h = Math.min(max, Math.max(MIN_HEIGHT, startH + startY - ev.clientY));
      setHeight(h);
    };
    const cleanup = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      window.removeEventListener('blur', up);
      document.body.classList.remove('dragging-row');
      if (dragCleanup.current === cleanup) dragCleanup.current = null;
    };
    const up = () => {
      cleanup();
      localStorage.setItem('syntex.terminalHeight', String(Math.round(h)));
    };
    dragCleanup.current?.();
    dragCleanup.current = cleanup;
    document.body.classList.add('dragging-row');
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
    window.addEventListener('blur', up);
  };

  return (
    <div className="terminal-panel" ref={panel} style={{ height }} hidden={!visible}>
      <div className="log-resizer" onMouseDown={startResize} title="Drag to resize" />
      <div className="terminal-header">
        <span className="terminal-title">Terminal</span>
        {folder && (
          <span className="muted terminal-folder" title={folder}>
            {folder}
          </span>
        )}
        <span className="spacer" />
        {agentSettings && onAgentSettings && onStartAgent && (
          <AgentButton
            agents={agents ?? null}
            settings={agentSettings}
            onChange={onAgentSettings}
            onRun={onStartAgent}
            prefix="▶ "
            runTitle={(a) => `Start ${a.name} in a new shell in the project folder (this shell ends).`}
          />
        )}
        {ended && (
          <button className="link" onClick={() => setSession((n) => n + 1)}>
            Start new shell
          </button>
        )}
        <button className="link" onClick={() => setSession((n) => n + 1)} title="End this shell and start a new one">
          ↻
        </button>
        <button className="link" onClick={onHide} title="Hide (the shell keeps running) · Ctrl+`">
          ▾
        </button>
        <button className="link" onClick={onClose} title="End the shell and close the terminal">
          ✕
        </button>
      </div>
      <div className="terminal-host" ref={host} />
    </div>
  );
}
