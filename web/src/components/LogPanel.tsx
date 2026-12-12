import { useState } from 'react';
import type { CompileResult, Diagnostic } from '../api';

interface Props {
  result: CompileResult | null;
  compiling: boolean;
  onJump: (d: Diagnostic) => void;
  onAiFix?: () => void;
}

export function LogPanel({ result, compiling, onJump, onAiFix }: Props) {
  const [showRaw, setShowRaw] = useState(false);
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
    <div className="log-panel">
      <div className="log-header">
        <span className={`dot ${compiling ? 'busy' : result ? (result.ok ? 'ok' : 'fail') : ''}`} />
        <span>{summary}</span>
        <span className="spacer" />
        {!compiling && errors.length > 0 && onAiFix && (
          <button className="ai-fix" onClick={onAiFix} title="Fix the error with Claude">
            ✨ Fix with AI
          </button>
        )}
        {result?.output && (
          <button className="link" onClick={() => setShowRaw((s) => !s)}>
            {showRaw ? 'Show list' : 'Show raw output'}
          </button>
        )}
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
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
