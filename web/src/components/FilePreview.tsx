import { useState } from 'react';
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
  const isImage = IMAGE_RE.test(file.path);
  const isPdf = /\.pdf$/i.test(file.path);
  const isFigure = isImage || isPdf || /\.eps$/i.test(file.path);
  const snippet = figureSnippet(file.path);

  return (
    <div className="file-preview">
      <div className="preview-media">
        {isImage && <img src={url} alt={file.path} />}
        {isPdf && <iframe src={url} title={file.path} />}
        {!isImage && !isPdf && <div className="placeholder">Bu dosya türü için önizleme yok.</div>}
      </div>
      <div className="preview-info">
        <div>
          <b>{file.path}</b> <span className="muted">{formatSize(file.size)}</span>
        </div>
        {/\.eps$/i.test(file.path) && (
          <p className="hint">
            Tectonic (XeTeX) EPS dosyalarını doğrudan kullanamaz; şekli PDF veya PNG olarak yüklemen gerekir.
          </p>
        )}
        {isFigure && (
          <>
            <pre className="snippet">{snippet}</pre>
            <div className="row">
              <button
                onClick={async () => {
                  await navigator.clipboard.writeText(snippet);
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1500);
                }}
              >
                {copied ? 'Kopyalandı' : 'Kodu kopyala'}
              </button>
              {canInsert && (
                <button className="primary" onClick={() => onInsert(snippet)}>
                  Son açılan .tex dosyasına ekle
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
