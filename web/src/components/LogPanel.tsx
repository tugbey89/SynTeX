import { useState } from 'react';
import type { CompileResult, Diagnostic } from '../api';

interface Props {
  result: CompileResult | null;
  compiling: boolean;
  onJump: (d: Diagnostic) => void;
}

export function LogPanel({ result, compiling, onJump }: Props) {
  const [showRaw, setShowRaw] = useState(false);
  const errors = result?.diagnostics.filter((d) => d.severity === 'error') ?? [];
  const warnings = result?.diagnostics.filter((d) => d.severity === 'warning') ?? [];

  let summary = 'Henüz derlenmedi';
  if (compiling) summary = 'Derleniyor…';
  else if (result) {
    summary = result.ok
      ? `Derleme başarılı (${(result.durationMs / 1000).toFixed(1)} sn)`
      : `Derleme başarısız: ${errors.length} hata`;
    if (warnings.length) summary += `, ${warnings.length} uyarı`;
  }

  return (
    <div className="log-panel">
      <div className="log-header">
        <span className={`dot ${compiling ? 'busy' : result ? (result.ok ? 'ok' : 'fail') : ''}`} />
        <span>{summary}</span>
        <span className="spacer" />
        {result?.output && (
          <button className="link" onClick={() => setShowRaw((s) => !s)}>
            {showRaw ? 'Listeyi göster' : 'Ham çıktıyı göster'}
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
                <span className="badge">{d.severity === 'error' ? 'Hata' : 'Uyarı'}</span>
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
