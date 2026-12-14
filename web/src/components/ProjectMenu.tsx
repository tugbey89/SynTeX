import { useEffect, useRef, useState } from 'react';
import type { ProjectInfo } from '../api';
import { Icon } from './Icon';

interface Props {
  /** Most recently opened first */
  projects: ProjectInfo[];
  current: string | null;
  onSwitch: (name: string) => void;
  /** Takes projects off this menu (they stay on the Projects screen) */
  onHide: (names: string[]) => void;
  onAllProjects: () => void;
}

/** Where a project lives: only on this computer, or also in Google Drive (shared or backed up). */
function Where({ p }: { p: ProjectInfo }) {
  return p.drive ? (
    <span className="where drive" title="Synced with Google Drive: shared with co-authors, or kept there as a copy">
      <Icon name="cloud" size={14} />
    </span>
  ) : (
    <span className="where local" title="Only on this computer">
      <Icon name="laptop" size={14} />
    </span>
  );
}

/**
 * The project switcher in the top bar: the projects opened lately, each marked as local or in
 * Google Drive. Projects can be taken off it one by one or all at once; opening one again (for
 * example from the Projects screen) puts it back.
 */
export function ProjectMenu({ projects, current, onSwitch, onHide, onAllProjects }: Props) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const cur = projects.find((p) => p.name === current);
  const shown = projects.filter((p) => p.inMenu !== false || p.name === current);
  const others = shown.filter((p) => p.name !== current);

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);

  return (
    <div className="project-pick" ref={box}>
      <button
        className="project-pill"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Project"
        title={cur ? `${cur.drive ? 'Synced with Google Drive' : 'Only on this computer'} · ${cur.path}` : 'Project'}
      >
        {cur && <Where p={cur} />}
        <span className="project-pill-name">{current ?? 'No project'}</span>
        <Icon name="chevron" size={14} className="project-chevron" />
      </button>
      {open && (
        <div className="project-menu" role="menu">
          {shown.map((p) => (
            <div key={p.name} className={`project-menu-row${p.name === current ? ' current' : ''}`}>
              <button
                className="project-menu-item"
                role="menuitem"
                title={p.path}
                onClick={() => {
                  setOpen(false);
                  if (p.name !== current) onSwitch(p.name);
                }}
              >
                <Where p={p} />
                <span className="name">{p.name}</span>
                {p.linked && <span className="muted note">{p.missing ? 'not found' : 'outside folder'}</span>}
                {p.name === current && <Icon name="check" size={14} />}
              </button>
              {p.name !== current && (
                <button className="project-menu-x" title="Take off this menu (the project isn't deleted)" aria-label={`Take ${p.name} off this menu`} onClick={() => onHide([p.name])}>
                  <Icon name="x" size={13} />
                </button>
              )}
            </div>
          ))}
          <div className="project-menu-foot">
            <span className="legend muted">
              <Icon name="laptop" size={12} /> this computer · <Icon name="cloud" size={12} /> Google Drive
            </span>
            <span className="grow" />
            <button className="link" disabled={!others.length} onClick={() => onHide(others.map((p) => p.name))} title="Take every other project off this menu; nothing is deleted">
              Clear menu
            </button>
            <button
              className="link"
              onClick={() => {
                setOpen(false);
                onAllProjects();
              }}
            >
              All projects…
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
