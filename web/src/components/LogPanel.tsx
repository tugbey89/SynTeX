import { useEffect, useRef, useState } from 'react';
import type { CompileResult, Diagnostic } from '../api';
import type { DocumentWords } from '../../../shared/wordCount.ts';
import { Icon } from './Icon';
import { WordCount } from './WordCount';

interface Props {
  result: CompileResult | null;
  compiling: boolean;
  onJump: (d: Diagnostic) => void;
  /** Without an argument: all errors and warnings; with one: only that error or warning */
  onAiFix?: (d?: Diagnostic) => void;
  /** The agent that "Fix with AI" runs on (AI settings), by name; null: an API model */
  fixAgent?: string | null;
  words?: DocumentWords | null;
}

const MIN_HEIGHT = 34; // header only
const DEFAULT_HEIGHT = 170;

export function LogPanel({ result, compiling, onJump, onAiFix, fixAgent, words }: Props) {
  const fixUses = fixAgent
    ? `Runs ${fixAgent} on this computer, with its own sign-in (no API key).`
    : 'Uses the API key set in AI settings; each request is billed by the provider.';
  const [showRaw, setShowRaw] = useState(false);
  const [height, setHeight] = useState(() => Number(localStorage.getItem('syntex.logHeight')) || DEFAULT_HEIGHT);
  const lastOpen = useRef(height > MIN_HEIGHT ? height : DEFAULT_HEIGHT);
  const panel = useRef<HTMLDivElement>(null);
  const dragCleanup = useRef<(() => void) | null>(null);
  useEffect(() => () => dragCleanup.current?.(), []);

  const saveHeight = (h: number) => {
    setHeight(h);
    if (h > MIN_HEIGHT) lastOpen.current = h;
    localStorage.setItem('syntex.logHeight', String(Math.round(h)));
  };

  /** Drag the top edge to resize; the editor keeps at least 80 px. */
  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    dragCleanup.current?.();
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
    const cleanup = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      window.removeEventListener('blur', up);
      document.body.classList.remove('dragging-row');
      dragCleanup.current = null;
    };
    const up = () => {
      cleanup();
      saveHeight(h);
    };
    dragCleanup.current = cleanup;
    document.body.classList.add('dragging-row');
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
    window.addEventListener('blur', up);
  };

  /** Double-click the edge: collapse to the header, or open again. */
  const toggleCollapsed = () => saveHeight(height > MIN_HEIGHT ? MIN_HEIGHT : lastOpen.current);

  const errors = result?.diagnostics.filter((d) => d.severity === 'error') ?? [];
  const warnings = result?.diagnostics.filter((d) => d.severity === 'warning') ?? [];

  let summary = 'Not compiled since it was opened';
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
        {words && <WordCount words={words} />}
        {!compiling && errors.length + warnings.length > 0 && onAiFix && (
          <button
            className="ai-fix"
            onClick={() => onAiFix()}
            title={`Fix all errors and warnings with AI, one file at a time (errors first). ${fixUses}`}
          >
            <Icon name="ai" size={13} /> Fix all <span className="via">· {fixAgent ?? 'API key'}</span>
          </button>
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
                    title={`Fix this ${d.severity} with AI. ${fixUses}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onAiFix(d);
                    }}
                  >
                    <Icon name="ai" size={12} /> Fix <span className="via">· {fixAgent ? 'agent' : 'API'}</span>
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
