import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { FileEntry, Peer } from '../api';

interface Props {
  /** Used to remember which folders are open, per project. */
  project: string;
  files: FileEntry[];
  /** All folders, empty ones too (files alone would hide empty folders) */
  folders?: string[];
  openPath: string | null;
  main: string | null;
  dirty: Set<string>;
  onOpen: (f: FileEntry) => void;
  /** With a folder: start the new file's path there. */
  onNewFile: (folder?: string) => void;
  onNewFolder: (parent?: string) => void;
  /** Only offered for empty folders */
  onDeleteFolder: (path: string) => void;
  onUpload: (files: File[]) => void;
  onRename: (f: FileEntry) => void;
  onDelete: (f: FileEntry) => void;
  onSetMain: (f: FileEntry) => void;
  /** Co-authors working on each file (Google Drive sync) */
  peers?: Map<string, Peer[]>;
}

interface Folder {
  name: string;
  path: string;
  folders: Folder[];
  files: FileEntry[];
  /** Files in this folder and all its subfolders. */
  count: number;
}

function icon(path: string): string {
  if (path.endsWith('.tex')) return '📄';
  if (path.endsWith('.bib')) return '📚';
  if (/\.(png|jpe?g|gif|pdf|eps|svg)$/i.test(path)) return '🖼';
  return '·';
}

const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1);

/** Builds a folder tree from the flat file list; folders first, then files, both by name. */
function buildTree(files: FileEntry[], folders: string[]): Folder {
  const root: Folder = { name: '', path: '', folders: [], files: [], count: 0 };
  const index = new Map<string, Folder>([['', root]]);
  /** The folder for "a/b" (`depth` = 2 parts of `parts`), made along with its parents if missing. */
  const folderAt = (parts: string[], depth: number): Folder => {
    let parent = root;
    for (let i = 0; i < depth; i++) {
      const path = parts.slice(0, i + 1).join('/');
      let folder = index.get(path);
      if (!folder) {
        folder = { name: parts[i], path, folders: [], files: [], count: 0 };
        index.set(path, folder);
        parent.folders.push(folder);
      }
      parent = folder;
    }
    return parent;
  };
  for (const d of folders) {
    const parts = d.split('/');
    folderAt(parts, parts.length);
  }
  for (const f of files) {
    const parts = f.path.split('/');
    folderAt(parts, parts.length - 1).files.push(f);
  }
  const finish = (d: Folder): number => {
    d.folders.sort((a, b) => byName(a.name, b.name));
    d.files.sort((a, b) => byName(baseName(a.path), baseName(b.path)));
    d.count = d.files.length + d.folders.reduce((n, sub) => n + finish(sub), 0);
    return d.count;
  };
  finish(root);
  return root;
}

/** Folders that contain the given file: "a/b/c.tex" → ["a", "a/b"]. */
function ancestors(path: string | null): string[] {
  if (!path) return [];
  const parts = path.split('/');
  return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join('/'));
}

const storageKey = (project: string) => `syntex.tree.${project}`;

function loadExpanded(project: string): Set<string> {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey(project)) ?? '[]');
    return new Set(Array.isArray(saved) ? saved.filter((x) => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

export function FileTree(props: Props) {
  const { project, files, folders = [], openPath, main, dirty, onOpen, onNewFile, onNewFolder, onDeleteFolder, onUpload, onRename, onDelete, onSetMain, peers } =
    props;
  const picker = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);
  const tree = useMemo(() => buildTree(files, folders), [files, folders]);
  // Folders start closed; the ones holding the main file or the open file open by themselves.
  const [expanded, setExpanded] = useState(() => loadExpanded(project));

  const update = (next: Set<string>) => {
    setExpanded(next);
    localStorage.setItem(storageKey(project), JSON.stringify([...next]));
  };

  useEffect(() => {
    const missing = [...ancestors(main), ...ancestors(openPath)].filter((p) => !expanded.has(p));
    if (missing.length) update(new Set([...expanded, ...missing]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [main, openPath]);

  const toggle = (path: string) => {
    const next = new Set(expanded);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    update(next);
  };

  const indent = (depth: number) => ({ paddingLeft: 12 + depth * 14 });

  const renderFolder = (d: Folder, depth: number): ReactNode[] =>
    [
      ...d.folders.map((sub) => {
        const open = expanded.has(sub.path);
        return [
          <li
            key={`dir:${sub.path}`}
            className="folder"
            style={indent(depth)}
            onClick={() => toggle(sub.path)}
            title={sub.path}
          >
            <span className="chevron">{open ? '▾' : '▸'}</span>
            <span className="icon">📁</span>
            <span className="name">{sub.name}</span>
            <span className="count">{sub.count || ''}</span>
            <span className="row-actions" onClick={(e) => e.stopPropagation()}>
              <button className="icon-btn" title={`New file in ${sub.path}`} onClick={() => onNewFile(sub.path)}>
                ＋
              </button>
              <button className="icon-btn" title={`New folder in ${sub.path}`} onClick={() => onNewFolder(sub.path)}>
                📁
              </button>
              {sub.count === 0 && sub.folders.length === 0 && (
                <button className="icon-btn" title="Delete this empty folder" onClick={() => onDeleteFolder(sub.path)}>
                  🗑
                </button>
              )}
            </span>
          </li>,
          ...(open ? renderFolder(sub, depth + 1) : []),
        ];
      }),
      ...d.files.map((f) => (
        <li
          key={f.path}
          className={`${f.path === openPath ? 'active' : ''} ${f.type === 'binary' ? 'binary' : ''}`}
          style={indent(depth)}
          onClick={() => onOpen(f)}
          title={f.path}
        >
          <span className="chevron" />
          <span className="icon">{icon(f.path)}</span>
          <span className="name">{baseName(f.path)}</span>
          {f.path === main && <span className="tag">main</span>}
          {dirty.has(f.path) && <span className="dirty">●</span>}
          {peers?.get(f.path)?.map((p) => (
            <span key={p.id} className="peer-dot" style={{ background: p.color }} title={`${p.name} is working on this file`} />
          ))}
          <span className="row-actions" onClick={(e) => e.stopPropagation()}>
            {f.path.endsWith('.tex') && f.path !== main && (
              <button className="icon-btn" title="Set as main file" onClick={() => onSetMain(f)}>
                ★
              </button>
            )}
            <button className="icon-btn" title="Rename / move" onClick={() => onRename(f)}>
              ✎
            </button>
            <button className="icon-btn" title="Delete" onClick={() => onDelete(f)}>
              🗑
            </button>
          </span>
        </li>
      )),
    ].flat();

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
        <span>Files</span>
        <span className="spacer" />
        <button className="icon-btn" title="New file" onClick={() => onNewFile()}>
          ＋
        </button>
        <button className="icon-btn" title="New folder" onClick={() => onNewFolder()}>
          📁
        </button>
        <button className="icon-btn" title="Upload files (figures, .bib…)" onClick={() => picker.current?.click()}>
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
      <ul className="file-tree">{renderFolder(tree, 0)}</ul>
      <div className="drop-hint">Drag and drop files here</div>
    </div>
  );
}
