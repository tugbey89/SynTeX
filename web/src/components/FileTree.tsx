import { useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import type { FileEntry, Peer } from '../api';
import { ContextMenu, type MenuEntry } from './ContextMenu';
import { Icon, type IconName } from './Icon';

type Kind = 'file' | 'folder';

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
  /** Into `folder` when given */
  onUpload: (files: File[], folder?: string) => void;
  onRename: (path: string, kind: Kind) => void;
  onDelete: (path: string, kind: Kind) => void;
  onDuplicate: (path: string, kind: Kind) => void;
  /** Drag and drop: move `path` into `folder` ('' = the top of the project) */
  onMove: (path: string, folder: string) => void;
  onSetMain: (f: FileEntry) => void;
  onDownload: (path: string) => void;
  onCopyPath: (path: string) => void;
  /** The open .tex file that "Insert into …" writes to; null when none is open */
  insertTarget: string | null;
  onInsert: (path: string) => void;
  /** Whether a file has something to insert (\input, a figure, \bibliography) */
  canInsert: (path: string) => boolean;
  /** Show in the file manager; only in the desktop app */
  onReveal?: (path: string, kind: Kind) => void;
  /** Co-authors working on each file (Google Drive sync) */
  peers?: Map<string, Peer[]>;
}

/** Drag data type for moving files and folders inside the tree */
const DRAG_TYPE = 'application/x-syntex-path';

interface Folder {
  name: string;
  path: string;
  folders: Folder[];
  files: FileEntry[];
  /** Files in this folder and all its subfolders. */
  count: number;
}

/** Icon and colour class of a file row, by its kind */
function iconKind(path: string): string {
  if (path.endsWith('.tex')) return 'tex';
  if (path.endsWith('.bib')) return 'bib';
  if (/\.(png|jpe?g|gif|pdf|eps|svg)$/i.test(path)) return 'img';
  return 'other';
}
const ICONS: Record<string, IconName> = { tex: 'filetext', bib: 'bib', img: 'image', other: 'file' };
const iconName = (path: string): IconName => ICONS[iconKind(path)];

const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1);
const parentOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));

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
  const { project, files, folders = [], openPath, main, dirty, peers } = props;
  const picker = useRef<HTMLInputElement>(null);
  /** The folder the file picker uploads into ('' = the usual place) */
  const uploadTarget = useRef('');
  /** Where a drag would drop: a folder path, '' for the top of the project, null when not dragging */
  const [dropFolder, setDropFolder] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuEntry[] } | null>(null);
  const tree = useMemo(() => buildTree(files, folders), [files, folders]);
  const byPath = useMemo(() => new Map(files.map((f) => [f.path, f])), [files]);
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

  const toggle = (path: string, open = !expanded.has(path)) => {
    const next = new Set(expanded);
    if (open) next.add(path);
    else next.delete(path);
    update(next);
  };

  const pickFiles = (folder = '') => {
    uploadTarget.current = folder;
    picker.current?.click();
  };

  // --- Menus -------------------------------------------------------------------

  const fileMenu = (f: FileEntry): MenuEntry[] => [
    { label: 'Open', run: () => props.onOpen(f) },
    ...(props.insertTarget && props.insertTarget !== f.path && props.canInsert(f.path)
      ? [{ label: `Insert into ${baseName(props.insertTarget)}`, run: () => props.onInsert(f.path) }]
      : []),
    ...(f.path.endsWith('.tex') && f.path !== main ? [{ label: 'Set as main file', run: () => props.onSetMain(f) }] : []),
    'separator',
    { label: 'Rename / move…', hint: 'F2', run: () => props.onRename(f.path, 'file') },
    { label: 'Duplicate…', run: () => props.onDuplicate(f.path, 'file') },
    { label: 'Copy path', run: () => props.onCopyPath(f.path) },
    { label: 'Download', run: () => props.onDownload(f.path) },
    ...(props.onReveal ? [{ label: 'Show in file manager', run: () => props.onReveal!(f.path, 'file') }] : []),
    'separator',
    { label: 'Delete…', hint: 'Del', danger: true, run: () => props.onDelete(f.path, 'file') },
  ];

  const folderMenu = (d: Folder): MenuEntry[] => [
    { label: 'New file here…', run: () => props.onNewFile(d.path) },
    { label: 'New folder here…', run: () => props.onNewFolder(d.path) },
    { label: 'Upload files here…', run: () => pickFiles(d.path) },
    'separator',
    { label: 'Rename / move…', hint: 'F2', run: () => props.onRename(d.path, 'folder') },
    { label: 'Duplicate…', run: () => props.onDuplicate(d.path, 'folder') },
    { label: 'Copy path', run: () => props.onCopyPath(d.path) },
    ...(props.onReveal ? [{ label: 'Show in file manager', run: () => props.onReveal!(d.path, 'folder') }] : []),
    'separator',
    { label: d.count ? 'Delete folder…' : 'Delete folder', hint: 'Del', danger: true, run: () => props.onDelete(d.path, 'folder') },
  ];

  const rootMenu = (): MenuEntry[] => [
    { label: 'New file…', run: () => props.onNewFile() },
    { label: 'New folder…', run: () => props.onNewFolder() },
    { label: 'Upload files…', run: () => pickFiles() },
    'separator',
    { label: 'Collapse all folders', run: () => update(new Set()) },
    ...(props.onReveal ? [{ label: 'Show project folder', run: () => props.onReveal!('', 'folder') }] : []),
  ];

  const openMenu = (e: MouseEvent, items: MenuEntry[]) => {
    e.preventDefault();
    e.stopPropagation();
    setMenu({ x: e.clientX, y: e.clientY, items });
  };

  /** The menu for a row opened from the keyboard (menu key, Shift+F10) or the ⋯ button */
  const menuAt = (el: Element, items: MenuEntry[]) => {
    const r = el.getBoundingClientRect();
    setMenu({ x: r.left + 24, y: r.bottom, items });
  };

  // --- Keyboard on a row ----------------------------------------------------------

  const rowKeys = (e: KeyboardEvent<HTMLLIElement>, path: string, kind: Kind, items: () => MenuEntry[]) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'F2') props.onRename(path, kind);
    else if (e.key === 'Delete') props.onDelete(path, kind);
    else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) menuAt(e.currentTarget, items());
    else if (e.key === 'Enter') {
      if (kind === 'folder') toggle(path);
      else {
        const f = byPath.get(path);
        if (f) props.onOpen(f);
      }
    } else if (kind === 'folder' && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) toggle(path, e.key === 'ArrowRight');
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const rows = [...(e.currentTarget.parentElement?.querySelectorAll<HTMLLIElement>('li') ?? [])];
      const i = rows.indexOf(e.currentTarget);
      rows[e.key === 'ArrowDown' ? i + 1 : i - 1]?.focus();
    } else return;
    e.preventDefault();
  };

  // --- Drag and drop ----------------------------------------------------------------

  /** Whether `path` (being dragged) may go into `folder` */
  const canDrop = (path: string, folder: string) =>
    folder !== path && !folder.startsWith(`${path}/`) && parentOf(path) !== folder;

  const dragOver = (e: DragEvent, folder: string) => {
    const types = e.dataTransfer.types;
    if (!types.includes(DRAG_TYPE) && !types.includes('Files')) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = types.includes(DRAG_TYPE) ? 'move' : 'copy';
    if (dropFolder !== folder) setDropFolder(folder);
  };

  const drop = (e: DragEvent, folder: string) => {
    e.preventDefault();
    e.stopPropagation();
    setDropFolder(null);
    const path = e.dataTransfer.getData(DRAG_TYPE);
    if (path) {
      if (canDrop(path, folder)) props.onMove(path, folder);
    } else if (e.dataTransfer.files.length) {
      props.onUpload([...e.dataTransfer.files], folder || undefined);
    }
  };

  const dragProps = (path: string) => ({
    draggable: true,
    onDragStart: (e: DragEvent) => {
      e.dataTransfer.setData(DRAG_TYPE, path);
      e.dataTransfer.setData('text/plain', path);
      e.dataTransfer.effectAllowed = 'copyMove';
    },
    onDragEnd: () => setDropFolder(null),
  });

  // --- Rows -------------------------------------------------------------------------

  const indent = (depth: number) => ({ paddingLeft: 12 + depth * 14 });

  const renderFolder = (d: Folder, depth: number): ReactNode[] =>
    [
      ...d.folders.map((sub) => {
        const open = expanded.has(sub.path);
        return [
          <li
            key={`dir:${sub.path}`}
            className={`folder ${dropFolder === sub.path ? 'drop-target' : ''}`}
            style={indent(depth)}
            tabIndex={-1}
            onClick={(e) => {
              e.currentTarget.focus();
              toggle(sub.path);
            }}
            onContextMenu={(e) => openMenu(e, folderMenu(sub))}
            onKeyDown={(e) => rowKeys(e, sub.path, 'folder', () => folderMenu(sub))}
            onDragOver={(e) => dragOver(e, sub.path)}
            onDrop={(e) => drop(e, sub.path)}
            {...dragProps(sub.path)}
            title={sub.path}
          >
            <span className="chevron"><Icon name={open ? 'chevron' : 'chevronRight'} size={12} /></span>
            <span className="icon folder-icon"><Icon name="folder" size={15} /></span>
            <span className="name">{sub.name}</span>
            <span className="count">{sub.count || ''}</span>
            <span className="row-actions" onClick={(e) => e.stopPropagation()}>
              <button className="icon-btn" title={`New file in ${sub.path}`} onClick={() => props.onNewFile(sub.path)}>
                <Icon name="plus" size={14} />
              </button>
              <button className="icon-btn" title="Rename / move (F2)" onClick={() => props.onRename(sub.path, 'folder')}>
                <Icon name="pencil" size={14} />
              </button>
              <button className="icon-btn" title="Delete (Del)" onClick={() => props.onDelete(sub.path, 'folder')}>
                <Icon name="trash" size={14} />
              </button>
              <button className="icon-btn" title="More (right-click)" onClick={(e) => menuAt(e.currentTarget, folderMenu(sub))}>
                <Icon name="more" size={14} />
              </button>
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
          tabIndex={-1}
          onClick={(e) => {
            e.currentTarget.focus();
            props.onOpen(f);
          }}
          onContextMenu={(e) => openMenu(e, fileMenu(f))}
          onKeyDown={(e) => rowKeys(e, f.path, 'file', () => fileMenu(f))}
          // Dropping on a file puts it in that file's folder
          onDragOver={(e) => dragOver(e, d.path)}
          onDrop={(e) => drop(e, d.path)}
          {...dragProps(f.path)}
          title={f.path}
        >
          <span className="chevron" />
          <span className={`icon ${iconKind(f.path)}`}><Icon name={iconName(f.path)} size={15} /></span>
          <span className="name">{baseName(f.path)}</span>
          {f.path === main && <span className="tag">main</span>}
          {dirty.has(f.path) && <span className="dirty">●</span>}
          {peers?.get(f.path)?.map((p) => (
            <span key={p.id} className="peer-dot" style={{ background: p.color }} title={`${p.name} is working on this file`} />
          ))}
          <span className="row-actions" onClick={(e) => e.stopPropagation()}>
            {f.path.endsWith('.tex') && f.path !== main && (
              <button className="icon-btn" title="Set as main file" onClick={() => props.onSetMain(f)}>
                <Icon name="star" size={14} />
              </button>
            )}
            <button className="icon-btn" title="Rename / move (F2)" onClick={() => props.onRename(f.path, 'file')}>
              <Icon name="pencil" size={14} />
            </button>
            <button className="icon-btn" title="Delete (Del)" onClick={() => props.onDelete(f.path, 'file')}>
              <Icon name="trash" size={14} />
            </button>
            <button className="icon-btn" title="More (right-click)" onClick={(e) => menuAt(e.currentTarget, fileMenu(f))}>
              <Icon name="more" size={14} />
            </button>
          </span>
        </li>
      )),
    ].flat();

  return (
    <div
      className={`file-tree-wrap ${dropFolder === '' ? 'drag-over' : ''}`}
      onDragOver={(e) => dragOver(e, '')}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDropFolder(null);
      }}
      onDrop={(e) => drop(e, '')}
      onContextMenu={(e) => openMenu(e, rootMenu())}
    >
      <div className="sidebar-title">
        <span>Files</span>
        <span className="spacer" />
        <button className="icon-btn" title="New file" onClick={() => props.onNewFile()}>
          <Icon name="plus" size={14} />
        </button>
        <button className="icon-btn" title="New folder" onClick={() => props.onNewFolder()}>
          <Icon name="folderplus" size={16} />
        </button>
        <button className="icon-btn" title="Upload files (figures, .bib…)" onClick={() => pickFiles()}>
          <Icon name="upload" size={16} />
        </button>
        <button className="icon-btn" title="Collapse all folders" onClick={() => update(new Set())}>
          <Icon name="collapse" size={16} />
        </button>
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            if (e.target.files?.length) props.onUpload([...e.target.files], uploadTarget.current || undefined);
            e.target.value = '';
          }}
        />
      </div>
      <ul className="file-tree">{renderFolder(tree, 0)}</ul>
      <div className="drop-hint">
        Drag files here to upload, or onto a folder. Drag rows to move them. Right-click for more.
      </div>
      {menu && <ContextMenu {...menu} onClose={() => setMenu(null)} />}
    </div>
  );
}
