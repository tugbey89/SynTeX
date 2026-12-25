import { useEffect, useMemo, useRef, useState } from 'react';
import { api, type ProjectInfo, type UpdateStatus } from '../api';
import { desktop } from '../desktop';
import { Dialog, useAsyncAction } from './Dialog';

type Sort = 'opened' | 'name' | 'modified';

interface Props {
  current: string | null;
  update: UpdateStatus | null;
  /** Saves the open project's unsaved changes (before it's renamed or removed) */
  saveCurrent: () => Promise<void>;
  onOpen: (name: string) => Promise<void>;
  onNew: () => void;
  onOpenFolder: () => void;
  onOpenShared: () => void;
  onCheckUpdates: () => void;
  /** The list changed; `renamed` / `removed` say what happened to the open project */
  onChanged: (list: ProjectInfo[], change?: { renamed?: [string, string]; removed?: string }) => void;
  onClose: () => void;
}

/** "5 min ago", "yesterday", "3 Mar" */
function when(t: number | undefined): string {
  if (!t) return '';
  const s = (Date.now() - t) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 2 * 86400) return 'yesterday';
  if (s < 14 * 86400) return `${Math.round(s / 86400)} days ago`;
  const d = new Date(t);
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) });
}

/** The last folders of a path: "/home/me/papers/2024/thesis" → "…/2024/thesis" */
function shortPath(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts.length > 3 ? `…/${parts.slice(-3).join('/')}` : path;
}

/** A name not in the list yet: "paper copy", "paper copy 2"… */
function freeName(base: string, list: ProjectInfo[]): string {
  const taken = new Set(list.map((p) => p.name.toLowerCase()));
  const stem = `${base} copy`.slice(0, 75);
  if (!taken.has(stem.toLowerCase())) return stem;
  for (let i = 2; ; i++) if (!taken.has(`${stem} ${i}`.toLowerCase())) return `${stem} ${i}`;
}

type Edit = { kind: 'rename' | 'duplicate' | 'remove'; name: string } | null;

/** Every project in one place: open, find, rename, duplicate, show in folder, remove. */
export function ProjectsDialog(props: Props) {
  const { update, saveCurrent, onOpen, onNew, onOpenFolder, onOpenShared, onCheckUpdates, onChanged, onClose } = props;
  const [list, setList] = useState<ProjectInfo[] | null>(null);
  // Follows renaming or removing the open project while the dialog is open.
  const [current, setCurrent] = useState(props.current);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<Sort>(() => (localStorage.getItem('syntex.projectSort') as Sort | null) ?? 'opened');
  const [edit, setEdit] = useState<Edit>(null);
  const [value, setValue] = useState('');
  const [highlight, setHighlight] = useState<string | null>(null);
  const act = useAsyncAction();
  const search = useRef<HTMLInputElement>(null);

  const reload = async () => {
    const l = await api.projects();
    setList(l);
    return l;
  };
  useEffect(() => {
    reload().catch((e) => act.setError((e as Error).message));
    search.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const shown = useMemo(() => {
    if (!list) return [];
    const q = query.trim().toLocaleLowerCase();
    const filtered = q
      ? list.filter((p) => p.name.toLocaleLowerCase().includes(q) || p.path.toLocaleLowerCase().includes(q))
      : list;
    const byName = (a: ProjectInfo, b: ProjectInfo) => a.name.localeCompare(b.name);
    const by = (k: 'opened' | 'modified') => (a: ProjectInfo, b: ProjectInfo) => (b[k] ?? 0) - (a[k] ?? 0) || byName(a, b);
    // Never-opened projects come after the opened ones, newest change first.
    const recent = (a: ProjectInfo, b: ProjectInfo) => (b.opened ?? 0) - (a.opened ?? 0) || by('modified')(a, b);
    return [...filtered].sort(sort === 'name' ? byName : sort === 'modified' ? by('modified') : recent);
  }, [list, query, sort]);

  const startEdit = (kind: NonNullable<Edit>['kind'], p: ProjectInfo) => {
    act.setError(null);
    setEdit({ kind, name: p.name });
    setValue(kind === 'rename' ? p.name : kind === 'duplicate' ? freeName(p.name, list ?? []) : '');
  };

  const apply = () =>
    act.run(async () => {
      if (!edit) return;
      const { kind, name } = edit;
      const target = value.trim();
      if (kind === 'remove') {
        if (name === current) await saveCurrent();
        await api.removeProject(name);
        const l = await reload();
        onChanged(l, { removed: name });
        if (name === current) setCurrent(null);
      } else if (kind === 'rename') {
        if (target !== name) {
          if (name === current) await saveCurrent();
          await api.renameProject(name, target);
          const l = await reload();
          onChanged(l, { renamed: [name, target] });
          if (name === current) setCurrent(target);
          setHighlight(target);
        }
      } else {
        await api.duplicateProject(name, target);
        onChanged(await reload());
        setHighlight(target);
      }
      setEdit(null);
    });

  const open = (name: string) =>
    act.run(async () => {
      await onOpen(name);
      onClose();
    });

  return (
    <Dialog
      title="Projects"
      wide
      onClose={onClose}
      footer={
        <>
          <span className="proj-version muted">
            SynTeX{update ? ` · ${update.current}` : ''}
            {' · '}
            <button className="link" onClick={onCheckUpdates}>
              {update?.available ? 'Update available' : 'Check for updates'}
            </button>
          </span>
          <span className="grow" />
          <button onClick={onClose}>Close</button>
        </>
      }
    >
      <div className="projects">
        <div className="proj-toolbar">
          <input
            ref={search}
            className="proj-search"
            placeholder="Search projects…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !act.busy && shown[0] && !shown[0].missing) void open(shown[0].name);
            }}
          />
          <select
            value={sort}
            onChange={(e) => {
              setSort(e.target.value as Sort);
              localStorage.setItem('syntex.projectSort', e.target.value);
            }}
            title="Order"
          >
            <option value="opened">Recently opened</option>
            <option value="modified">Recently changed</option>
            <option value="name">Name</option>
          </select>
          <span className="grow" />
          <button onClick={onNew}>＋ New project</button>
          <button onClick={onOpenFolder} title="Add a folder on your computer to the list, leaving it in place">
            📂 Open folder
          </button>
          <button onClick={onOpenShared} title="Open a project someone shared with you on Google Drive">
            ☁ Open shared
          </button>
        </div>

        {!list && !act.error && <p className="hint">Loading…</p>}
        {list && !shown.length && <p className="hint">{query ? 'No project matches.' : 'No projects yet.'}</p>}
        <ul className="proj-list">
          {shown.map((p) => {
            const editing = edit?.name === p.name ? edit : null;
            return (
              <li
                key={p.name}
                className={`proj-row${p.name === current ? ' current' : ''}${p.name === highlight ? ' highlight' : ''}${p.missing ? ' missing' : ''}`}
              >
                <button
                  className="proj-main"
                  disabled={p.missing || act.busy}
                  onClick={() => open(p.name)}
                  title={p.missing ? `Folder not found: ${p.path}` : `Open ${p.name}\n${p.path}`}
                >
                  <span className="proj-name">
                    {p.name}
                    {p.name === current && <span className="badge">open</span>}
                    {p.drive && <span className="badge drive">☁ Drive</span>}
                    {p.linked && !p.missing && <span className="badge">📂 outside folder</span>}
                    {p.missing && <span className="badge warn">folder not found</span>}
                  </span>
                  <span className="proj-meta">
                    {p.linked ? shortPath(p.path) : 'Projects folder'}
                    {p.opened ? ` · opened ${when(p.opened)}` : ''}
                    {p.modified ? ` · changed ${when(p.modified)}` : ''}
                  </span>
                </button>
                {!editing && (
                  <span className="proj-actions">
                    {!p.missing && (
                      <>
                        <button className="link" onClick={() => startEdit('rename', p)}>
                          Rename
                        </button>
                        <button className="link" onClick={() => startEdit('duplicate', p)}>
                          Duplicate
                        </button>
                        {desktop?.showFolder && (
                          <button className="link" onClick={() => void desktop?.showFolder?.(p.path)}>
                            Show folder
                          </button>
                        )}
                      </>
                    )}
                    <button className="link danger-text" onClick={() => startEdit('remove', p)}>
                      {p.linked ? 'Remove from list' : 'Move to trash'}
                    </button>
                  </span>
                )}
                {editing && editing.kind !== 'remove' && (
                  <div className="proj-edit">
                    <label>
                      {editing.kind === 'rename' ? 'New name' : 'Name of the copy'}
                      <input
                        autoFocus
                        value={value}
                        onChange={(e) => setValue(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !act.busy && value.trim()) void apply();
                          if (e.key === 'Escape') {
                            e.preventDefault();
                            e.stopPropagation();
                            setEdit(null);
                          }
                        }}
                      />
                    </label>
                    <button onClick={() => setEdit(null)}>Cancel</button>
                    <button className="primary" disabled={act.busy || !value.trim()} onClick={apply}>
                      {editing.kind === 'rename' ? 'Rename' : 'Duplicate'}
                    </button>
                    <p className="hint">
                      {editing.kind === 'rename'
                        ? p.linked
                          ? 'Only the name in SynTeX changes; the folder keeps its name and place.'
                          : 'The project\'s folder in the projects folder is renamed.'
                        : `A new project in the projects folder with the same files; build output and history aren't copied${p.drive ? ', and the copy isn\'t synced with Google Drive' : ''}.`}
                    </p>
                  </div>
                )}
                {editing?.kind === 'remove' && (
                  <div className="proj-edit confirm">
                    <p>
                      {p.linked ? (
                        <>
                          <b>{p.name}</b> leaves the list. The folder and its files stay where they are.
                        </>
                      ) : (
                        <>
                          <b>{p.name}</b> moves to the <code>.trash</code> folder inside the projects folder; you can get it
                          back from there with your file manager.
                        </>
                      )}
                      {p.drive && ' Syncing with Google Drive stops; the Drive folder and co-authors\' copies aren\'t touched.'}
                    </p>
                    <button onClick={() => setEdit(null)}>Cancel</button>
                    <button className="danger" disabled={act.busy} onClick={apply}>
                      {p.linked ? 'Remove from list' : 'Move to trash'}
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        {act.error && <p className="form-error">{act.error}</p>}
      </div>
    </Dialog>
  );
}
