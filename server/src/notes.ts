/** Co-authors' notes: one file per event in the project's .syntex-notes folder (see shared/notes.ts). */
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { NOTES_DIR, noteThreads, type NoteEvent, type NewNoteEvent } from '../../shared/notes.ts';
import { HttpError } from './paths.ts';

const FILE = /^(\d{13}-[a-z0-9]{8})\.json$/;
const MAX_TEXT = 10_000;
const TYPES = new Set(['note', 'reply', 'resolve', 'reopen', 'delete', 'move']);

/** Events don't change once written, so each file is read once. */
const known = new Map<string, NoteEvent>();
const MAX_KNOWN = 20_000;

export async function readNotes(dir: string): Promise<NoteEvent[]> {
  const folder = join(dir, NOTES_DIR);
  if (!existsSync(folder)) return [];
  const names = (await readdir(folder)).filter((n) => FILE.test(n));
  if (known.size > MAX_KNOWN) known.clear();
  const events = await Promise.all(
    names.map(async (name) => {
      const full = join(folder, name);
      let e = known.get(full);
      if (!e) {
        try {
          const parsed = JSON.parse(await readFile(full, 'utf8')) as NoteEvent;
          if (!isEvent(parsed)) return null;
          e = { ...parsed, id: FILE.exec(name)![1] };
          known.set(full, e);
        } catch {
          return null; // half written, or not one of ours
        }
      }
      return e;
    }),
  );
  return events.filter((e): e is NoteEvent => !!e);
}

const isString = (v: unknown, max = MAX_TEXT): v is string => typeof v === 'string' && v.length <= max;

/** Checks the shape: the files also come from co-authors' computers. */
function isEvent(e: unknown): e is NoteEvent {
  const v = e as Record<string, unknown> | null;
  if (!v || typeof v !== 'object' || !TYPES.has(v.type as string)) return false;
  if (typeof v.at !== 'number' || !isString(v.by, 200) || !isString(v.thread, 100)) return false;
  if ((v.type === 'note' || v.type === 'reply') && !isString(v.text)) return false;
  if ((v.type === 'note' || v.type === 'move') && !isString(v.file, 1000)) return false;
  if (v.type === 'note') {
    const a = v.anchor as Record<string, unknown> | null;
    return !!a && isString(a.quote) && isString(a.before) && isString(a.after) && typeof a.line === 'number';
  }
  return true;
}

function sanitizeEvent(event: NewNoteEvent, id: string, now: number): NoteEvent | null {
  if (!event || typeof event !== 'object') return null;
  const base = { id, at: now, by: event.by, thread: event.type === 'note' ? id : event.thread };
  switch (event.type) {
    case 'note': {
      const a = event.anchor;
      if (!a || typeof a !== 'object') return null;
      return {
        ...base,
        type: 'note',
        file: event.file,
        text: event.text,
        anchor: { quote: a.quote, before: a.before, after: a.after, line: a.line },
      };
    }
    case 'reply':
      return { ...base, type: 'reply', text: event.text };
    case 'move':
      return { ...base, type: 'move', file: event.file };
    case 'resolve':
    case 'reopen':
    case 'delete':
      return { ...base, type: event.type };
    default:
      return null;
  }
}

export async function addNote(dir: string, event: NewNoteEvent, now = Date.now()): Promise<NoteEvent> {
  const id = `${String(now).padStart(13, '0')}-${randomBytes(6).toString('hex').slice(0, 8)}`;
  const e = sanitizeEvent(event, id, now);
  if (!e || !isEvent(e)) throw new HttpError(400, 'Not a note, or it is too long');
  if ((e.type === 'note' || e.type === 'reply') && !e.text.trim()) throw new HttpError(400, 'The note is empty');
  if (e.type !== 'note' && !noteThreads(await readNotes(dir)).some((t) => t.id === e.thread)) throw new HttpError(404, 'That note is gone');
  await mkdir(join(dir, NOTES_DIR), { recursive: true });
  await writeFile(join(dir, NOTES_DIR, `${id}.json`), JSON.stringify(e, null, 1), { flag: 'wx' });
  return e;
}

/** After files were renamed or moved: their notes go with them. */
export async function moveNotes(dir: string, moved: [from: string, to: string][]): Promise<void> {
  const to = new Map(moved);
  for (const t of noteThreads(await readNotes(dir))) {
    const file = to.get(t.file);
    if (file) await addNote(dir, { type: 'move', thread: t.id, by: '', file });
  }
}
