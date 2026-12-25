import { useEffect, useRef, useState } from 'react';
import type { FileEntry } from '../api';

interface Props {
  file: FileEntry;
  url: string;
  canInsert: boolean;
  onInsert: (snippet: string) => void;
}

const IMAGE_RE = /\.(png|jpe?g|gif|svg)$/i;

function figureSnippet(path: string): string {
  const label = path
    .split('/')
    .pop()!
    .replace(/\.[^.]+$/, '')
    .replace(/[^A-Za-z0-9-]+/g, '-')
    .toLowerCase();
  return `\\begin{figure}[ht]
  \\centering
  \\includegraphics[width=0.8\\linewidth]{${path}}
  \\caption{}
  \\label{fig:${label}}
\\end{figure}
`;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function FilePreview({ file, url, canInsert, onInsert }: Props) {
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef(0);
  useEffect(() => {
    setCopied(false);
    window.clearTimeout(copyTimer.current);
    return () => window.clearTimeout(copyTimer.current);
  }, [file.path]);
  const isImage = IMAGE_RE.test(file.path);
  const isPdf = /\.pdf$/i.test(file.path);
  const isFigure = isImage || isPdf || /\.eps$/i.test(file.path);
  const snippet = figureSnippet(file.path);

  return (
    <div className="file-preview">
      <div className="preview-media">
        {isImage && <img src={url} alt={file.path} />}
        {isPdf && <iframe src={url} title={file.path} />}
        {!isImage && !isPdf && <div className="placeholder">No preview for this file type.</div>}
      </div>
      <div className="preview-info">
        <div>
          <b>{file.path}</b> <span className="muted">{formatSize(file.size)}</span>
        </div>
        {/\.eps$/i.test(file.path) && (
          <p className="hint">
            Tectonic (XeTeX) can't use EPS files directly; upload the figure as PDF or PNG instead.
          </p>
        )}
        {isFigure && (
          <>
            <pre className="snippet">{snippet}</pre>
            <div className="row">
              <button
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(snippet);
                    setCopied(true);
                    window.clearTimeout(copyTimer.current);
                    copyTimer.current = window.setTimeout(() => setCopied(false), 1500);
                  } catch {
                    /* clipboard denied */
                  }
                }}
              >
                {copied ? 'Copied' : 'Copy code'}
              </button>
              {canInsert && (
                <button className="primary" onClick={() => onInsert(snippet)}>
                  Insert into last opened .tex file
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
