// Choosing from Drive in the system browser. In the desktop app the Google Picker can't run in
// SynTeX's own window: it needs a Google sign-in in that window, and Google sends sign-in to the
// system browser. So the app asks for a pick here, opens SynTeX's page in the browser (where the
// user is signed in to Google), that page runs the Picker and reports the choice back here, and
// the app collects it.
import { randomBytes } from 'node:crypto';
import { HttpError } from '../paths.ts';

export interface PickedDoc {
  id: string;
  name: string;
  mimeType: string;
}

export interface PickRequest {
  kind: 'folder' | 'files';
  parent?: string;
}

interface Pending extends PickRequest {
  at: number;
  /** undefined: not chosen yet; [] cancelled */
  result?: PickedDoc[];
}

const TTL = 15 * 60_000;
const picks = new Map<string, Pending>();

function prune() {
  for (const [k, v] of picks) if (Date.now() - v.at > TTL) picks.delete(k);
}

function get(id: string): Pending {
  prune();
  const p = picks.get(id);
  if (!p) throw new HttpError(404, 'This choice has expired or was already made. Start again from SynTeX.');
  return p;
}

export function startPick(req: PickRequest): string {
  prune();
  const kind = req.kind === 'files' ? 'files' : 'folder';
  const parent = typeof req.parent === 'string' && /^[\w-]{1,200}$/.test(req.parent) ? req.parent : undefined;
  const id = randomBytes(24).toString('base64url');
  picks.set(id, { kind, parent, at: Date.now() });
  return id;
}

/** What the browser page should ask for. */
export function pickRequest(id: string): PickRequest {
  const p = get(id);
  if (p.result) throw new HttpError(409, 'This choice was already made. You can close this tab.');
  return { kind: p.kind, ...(p.parent ? { parent: p.parent } : {}) };
}

/** The browser page reports the choice; an empty list means cancelled. */
export function finishPick(id: string, docs: unknown): void {
  const p = get(id);
  if (p.result) throw new HttpError(409, 'This choice was already made. You can close this tab.');
  const list = Array.isArray(docs) ? docs : [];
  const clean = list
    .filter((d): d is PickedDoc => !!d && typeof d.id === 'string' && /^[\w-]{1,200}$/.test(d.id))
    .map((d) => ({ id: d.id, name: String(d.name ?? '').slice(0, 500), mimeType: String(d.mimeType ?? '').slice(0, 200) }));
  p.result = p.kind === 'folder' ? clean.slice(0, 1) : clean.slice(0, 500);
}

/** For the app: null while waiting; the picked items once chosen ([] if cancelled). Forgotten once read. */
export function pickResult(id: string): PickedDoc[] | null {
  const p = get(id);
  if (!p.result) return null;
  picks.delete(id);
  return p.result;
}

/** The app gave up waiting. */
export function cancelPick(id: string): void {
  picks.delete(id);
}
