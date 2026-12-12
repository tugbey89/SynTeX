import type { FileEntry } from '../api';

interface Props {
  files: FileEntry[];
  openPath: string | null;
  main: string | null;
  dirty: Set<string>;
  onOpen: (f: FileEntry) => void;
}

function icon(path: string): string {
  if (path.endsWith('.tex')) return '📄';
  if (path.endsWith('.bib')) return '📚';
  if (/\.(png|jpe?g|pdf|eps|svg)$/i.test(path)) return '🖼';
  return '·';
}

export function FileTree({ files, openPath, main, dirty, onOpen }: Props) {
  return (
    <ul className="file-tree">
      {files.map((f) => {
        return (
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
          </li>
        );
      })}
    </ul>
  );
}
