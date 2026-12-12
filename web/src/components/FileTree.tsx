import { useRef, useState } from 'react';
import type { FileEntry } from '../api';

interface Props {
  files: FileEntry[];
  openPath: string | null;
  main: string | null;
  dirty: Set<string>;
  onOpen: (f: FileEntry) => void;
  onNewFile: () => void;
  onUpload: (files: File[]) => void;
  onRename: (f: FileEntry) => void;
  onDelete: (f: FileEntry) => void;
  onSetMain: (f: FileEntry) => void;
}

function icon(path: string): string {
  if (path.endsWith('.tex')) return '📄';
  if (path.endsWith('.bib')) return '📚';
  if (/\.(png|jpe?g|gif|pdf|eps|svg)$/i.test(path)) return '🖼';
  return '·';
}

export function FileTree(props: Props) {
  const { files, openPath, main, dirty, onOpen, onNewFile, onUpload, onRename, onDelete, onSetMain } = props;
  const picker = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);

  return (
    <div
      className={`file-tree-wrap ${dragOver ? 'drag-over' : ''}`}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        if (e.dataTransfer.files.length) onUpload([...e.dataTransfer.files]);
      }}
    >
      <div className="sidebar-title">
        <span>Dosyalar</span>
        <span className="spacer" />
        <button className="icon-btn" title="Yeni dosya" onClick={onNewFile}>
          ＋
        </button>
        <button className="icon-btn" title="Dosya yükle (şekil, .bib…)" onClick={() => picker.current?.click()}>
          ⇪
        </button>
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            if (e.target.files?.length) onUpload([...e.target.files]);
            e.target.value = '';
          }}
        />
      </div>
      <ul className="file-tree">
        {files.map((f) => (
          <li
            key={f.path}
            className={`${f.path === openPath ? 'active' : ''} ${f.type === 'binary' ? 'binary' : ''}`}
            onClick={() => onOpen(f)}
            title={f.path}
          >
            <span className="icon">{icon(f.path)}</span>
            <span className="name">{f.path}</span>
            {f.path === main && <span className="tag">ana</span>}
            {dirty.has(f.path) && <span className="dirty">●</span>}
            <span className="row-actions" onClick={(e) => e.stopPropagation()}>
              {f.path.endsWith('.tex') && f.path !== main && (
                <button className="icon-btn" title="Ana dosya yap" onClick={() => onSetMain(f)}>
                  ★
                </button>
              )}
              <button className="icon-btn" title="Yeniden adlandır / taşı" onClick={() => onRename(f)}>
                ✎
              </button>
              <button className="icon-btn" title="Sil" onClick={() => onDelete(f)}>
                🗑
              </button>
            </span>
          </li>
        ))}
      </ul>
      <div className="drop-hint">Dosyaları buraya sürükleyip bırakabilirsin</div>
    </div>
  );
}
