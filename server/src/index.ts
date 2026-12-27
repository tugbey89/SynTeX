import Fastify, { type FastifyReply } from 'fastify';
import fastifyStatic from '@fastify/static';
import { createReadStream, existsSync, readFileSync } from 'node:fs';
import { copyFile, cp, mkdir, readdir, readFile, rename, rmdir, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import { AI_SLOTS, DEFAULT_MODEL, MODELS, PROVIDERS, aiError, credentialSources, getModels, getOpenAlexKey, getRoutes, getTranslationEmail, normalizeApiKey, saveOpenAlexKey, setApiKey, setModels, setRoute, setTranslationEmail, settingsFile, type Provider } from './ai/client.ts';
import { checkApiKey } from './ai/llm.ts';
import { ask, explainPassage, explainWord, fixCompileError, recentTurns, reviewForJournal, rewrite, type AskInput, type FixInput, type RewriteInput } from './ai/features.ts';
import { agentChat, noteSave, stopChat, undoChat, type ChatInput, type Snapshot } from './ai/agentChat.ts';
import { projectContext, type ProjectContext, type ProjectFile } from './ai/projectContext.ts';
import { checkCitation, checkClaims, choosePdf, citationState, judgeSource, keepText, markFine, suggestSources, type CheckInput, type SuggestInput } from './citations.ts';
import { openPdf, type WorkId } from './literature.ts';
import { checkOnline, type BibWork } from './bibOnline.ts';
import { draftReplies, makeLetter, paperChanges, saveResponse, savedResponse, splitComments, type LetterItem, type PaperChange, type RefereeComment } from './response.ts';
import { checkNumbers } from './numbers.ts';
import { changePoints, changesPdf, type CompareWith } from './changes.ts';
import { compile, findTectonic, stopCompiles, tectonicVersion, whenCompiled } from './compiler.ts';
import { analyse, convertInPlace, convertProject, getJournal, previewConversion } from './convert/index.ts';
import { JOURNALS, type ConvertOptions } from './convert/journals.ts';
import { FREE_LIMIT, lookupWord, translatePassage, type Languages } from './dictionary.ts';
import { fetchDoi } from './doi.ts';
import { checkOpenAlexKey, referenceDetails } from './references.ts';
import {
  HttpError,
  buildOutput,
  PROJECTS_DIR,
  TEMPLATES_DIR,
  WEB_DIST,
  checkNewPath,
  isInside,
  projectDir,
  safeJoin,
  samePath,
} from './paths.ts';
import { keepOriginal, listVersions, moveHistory, readVersion, recordVersion } from './history.ts';
import { linkFolder, unlinkProject } from './links.ts';
import { writeJson } from './jsonFile.ts';
import { checkNewName, duplicateProject, hideFromMenu, listProjectSummaries, markOpened, renameProject, trashProject } from './projects.ts';
import { forwardSearch, inverseSearch, loadSynctex } from './synctex.ts';
import { isSameOrigin, registerTerminal, stopTerminals } from './terminal.ts';
import { applyUpdate, checkForUpdates } from './update.ts';
import { registerGoogle } from './google/routes.ts';
import { flushAllEngines, flushBeforeCompile, stopAllEngines } from './google/sync.ts';
import { startBackup, stopBackup } from './google/backup.ts';
import { registerPaperpal } from './paperpal.ts';
import { createHash } from 'node:crypto';
import type { NewNoteEvent } from '../../shared/notes.ts';
import { addNote, moveNotes, readNotes } from './notes.ts';
import { buildPackage, createPackage, type PackageOptions } from './submission.ts';
import { TEMPLATES } from './templates.ts';
import { decodeText, readTextFile, toLF, writeTextFile } from './text.ts';

const PORT = Number(process.env.SYNTEX_PORT ?? 3001);
const HOST = '127.0.0.1'; // reachable only from this computer

const TEXT_EXT = new Set(['.tex', '.bib', '.cls', '.sty', '.bst', '.txt', '.md', '.csv', '.json']);
const MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
};

const app = Fastify({ logger: { level: 'warn' }, bodyLimit: 50 * 1024 * 1024 });

// Register @fastify/websocket first so its onRequest hook marks request.ws before our
// Host/Origin guard can reject an upgrade with 403; otherwise its onResponse hook won't
// destroy the raw upgrade socket.
await registerTerminal(app);

// Only answer requests addressed to this computer. Binding to 127.0.0.1 alone isn't enough:
// a website can resolve its own domain to 127.0.0.1 (DNS rebinding) and send requests through
// the browser. Those requests carry that domain in the Host header.
const LOCAL_HOST_RE = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i;
app.addHook('onRequest', async (req, reply) => {
  if (!LOCAL_HOST_RE.test(req.headers.host ?? '')) {
    return reply.header('Connection', 'close').code(403).send({ error: 'Only accessible from this computer' });
  }
  if (req.headers.origin && !isSameOrigin(req.headers.origin, req.headers.host)) {
    return reply.header('Connection', 'close').code(403).send({ error: 'Cross-origin requests are blocked' });
  }
});

// Uploads arrive as raw bytes.
app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer' }, (_req, body, done) =>
  done(null, body),
);

app.setErrorHandler((err: Error & { statusCode?: number }, _req, reply) => {
  const status = err instanceof HttpError ? err.status : (err.statusCode ?? 500);
  if (status >= 500) app.log.error(err);
  reply.status(status).send({ error: err.message });
});

interface FileEntry {
  path: string;
  type: 'text' | 'binary';
  size: number;
  /** Last modified (ms), so the interface notices files changed outside the editor */
  mtime: number;
}

/** Keep the interface from freezing if a very broad folder (e.g. all of Documents) is opened by mistake. */
const MAX_FILES = 5000;
const SKIP_DIRS = new Set(['node_modules', '__pycache__']);

/**
 * Files and folders (empty ones too, such as "figures" or "sections/appendix", so the tree can show
 * them) in one walk. The interface asks every few seconds to notice changes made outside SynTeX, so
 * each folder's entries are looked at in parallel rather than one after another.
 */
async function scanProject(dir: string): Promise<{ files: FileEntry[]; folders: string[] }> {
  const files: FileEntry[] = [];
  const folders: string[] = [];
  let left = MAX_FILES;
  const walk = async (d: string, isRoot = false): Promise<void> => {
    let rawEntries;
    try {
      rawEntries = await readdir(d, { withFileTypes: true });
    } catch (e) {
      if (isRoot) throw e;
      return; // unreadable or vanished subdirectory
    }
    const entries = rawEntries.filter((e) => !e.name.startsWith('.') && !SKIP_DIRS.has(e.name)); // .syntex, .keep, .git vb.
    const subdirs: string[] = [];
    const found: string[] = [];
    for (const e of entries) {
      const full = join(d, e.name);
      if (e.isDirectory()) subdirs.push(full);
      else if (e.isFile()) found.push(full);
    }
    left -= found.length;
    if (left < 0) throw new HttpError(400, `This folder has more than ${MAX_FILES} files; open the paper's own folder instead.`);
    const rel = (full: string) => relative(dir, full).split(sep).join('/');
    const stats = await Promise.all(found.map((full) => stat(full).catch(() => null)));
    found.forEach((full, i) => {
      const s = stats[i];
      if (!s) return; // removed meanwhile
      files.push({
        path: rel(full),
        type: TEXT_EXT.has(extname(full).toLowerCase()) ? 'text' : 'binary',
        size: s.size,
        mtime: Math.round(s.mtimeMs),
      });
    });
    folders.push(...subdirs.map(rel));
    await Promise.all(subdirs.map((sub) => walk(sub)));
  };
  await walk(dir, true);
  files.sort((a, b) => a.path.localeCompare(b.path));
  folders.sort((a, b) => a.localeCompare(b));
  return { files, folders };
}

const listFiles = async (dir: string) => (await scanProject(dir)).files;

// --- Project settings (.syntex/config.json) --------------------------------

interface ProjectConfig {
  main?: string;
}

async function readConfig(dir: string): Promise<ProjectConfig> {
  try {
    return JSON.parse(await readFile(join(dir, '.syntex', 'config.json'), 'utf8'));
  } catch {
    return {};
  }
}

const writeConfig = (dir: string, cfg: ProjectConfig) => writeJson(join(dir, '.syntex', 'config.json'), cfg, 0o644);

function requirePath(path: string | undefined): string {
  if (typeof path !== 'string' || !path.trim()) throw new HttpError(400, 'path is required');
  // Paths in the API use "/"; on Windows also accept "\" typed by the user.
  return process.platform === 'win32' ? path.trim().replace(/\\/g, '/') : path.trim();
}

/** Resolves a project-relative path, normalizes it to canonical `/`, and blocks root or hidden (`.syntex`, `.git`, …) paths. */
function projectPath(dir: string, rawPath: string | undefined): { rel: string; full: string } {
  const raw = requirePath(rawPath).replace(/\/+$/, '');
  const full = safeJoin(dir, raw);
  if (full === dir) throw new HttpError(400, 'path is required');
  const rel = relative(dir, full).split(sep).join('/');
  if (rel.split('/').some((part) => part.startsWith('.'))) {
    throw new HttpError(400, 'Access to hidden files is blocked');
  }
  return { rel, full };
}

function requireTexMain(dir: string, rawMain: unknown): { rel: string; full: string } {
  const input = rawMain === undefined ? 'main.tex' : rawMain;
  if (typeof input !== 'string' || !input.trim()) throw new HttpError(400, 'main must be a .tex file');
  const { rel, full } = projectPath(dir, input);
  if (!/\.tex$/i.test(rel)) throw new HttpError(400, 'The main file must be a .tex file');
  return { rel, full };
}

type P = { Params: { project: string } };
type PF = P & { Querystring: { path?: string } };

// --- General -------------------------------------------------------------

app.get('/api/status', async () => {
  const bin = findTectonic();
  return {
    tectonic: bin ? tectonicVersion(bin) : null,
    projectsDir: PROJECTS_DIR,
    templates: Object.entries(TEMPLATES).map(([id, t]) => ({ id, label: t.label })),
  };
});

// --- Updates --------------------------------------------------------------

app.get<{ Querystring: { force?: string } }>('/api/update', (req) => checkForUpdates(req.query.force === '1'));

// Runs git, npm and a build in the repository: only the SynTeX interface itself may ask.
app.post('/api/update/apply', async (req) => {
  if (!isSameOrigin(req.headers.origin, req.headers.host)) throw new HttpError(403, 'Only SynTeX itself can do this');
  return applyUpdate();
});

app.post<{ Body: { doi?: string; existingKeys?: string[] } }>('/api/doi', async (req) => {
  return fetchDoi(req.body?.doi ?? '', req.body?.existingKeys ?? []);
});

// Abstract, citation count and open-access PDF of a cited work (for the PDF's citation popup)
app.get<{ Querystring: { doi?: string; title?: string } }>('/api/reference', async (req) => {
  return referenceDetails({ doi: req.query.doi, title: req.query.title });
});

// --- Projeler ------------------------------------------------------------

/** A word clicked in the PDF: English definitions and translations from free dictionaries */
app.get<{ Querystring: { word?: string } & Languages }>('/api/dictionary', async (req) => lookupWord(req.query.word ?? '', req.query));

/** The email sent with free translations for the higher daily limit */
app.get('/api/translate/settings', async () => ({ email: await getTranslationEmail(), limits: FREE_LIMIT }));
app.put<{ Body: { email?: string | null } }>('/api/translate/settings', async (req) => ({
  email: await setTranslationEmail(req.body?.email ?? null),
  limits: FREE_LIMIT,
}));

/** Text selected in the PDF, translated by a free service */
app.post<{ Body: { text?: string } & Languages }>('/api/translate', async (req) => translatePassage(req.body?.text ?? '', req.body ?? {}));

app.get('/api/projects', () => listProjectSummaries());

/** Takes projects off the top bar's project menu (they stay on the Projects screen). */
app.post<{ Body: { names?: unknown } }>('/api/project-menu/hide', async (req) => {
  const names = Array.isArray(req.body?.names) ? req.body.names.filter((n): n is string => typeof n === 'string') : [];
  await hideFromMenu(names);
  return { ok: true };
});

app.post<P>('/api/projects/:project/opened', async (req) => {
  await markOpened(req.params.project);
  return { ok: true };
});

// Renames the project itself (/rename renames a file in it).
app.put<P & { Body: { name?: string } }>('/api/projects/:project/name', async (req) => {
  await renameProject(req.params.project, req.body?.name ?? '');
  return { name: (req.body?.name ?? '').trim() };
});

app.post<P & { Body: { name?: string } }>('/api/projects/:project/duplicate', async (req) => {
  await duplicateProject(req.params.project, req.body?.name ?? '');
  return { name: (req.body?.name ?? '').trim() };
});

// A project in the projects folder goes to its .trash; an outside folder only leaves the list.
app.delete<P>('/api/projects/:project', async (req) => trashProject(req.params.project));

// Adds a folder outside the projects folder to the list, leaving it in place.
app.post<{ Body: { path?: string } }>('/api/projects/link', async (req) => ({
  name: await linkFolder(req.body?.path ?? ''),
}));

app.delete<P>('/api/projects/:project/link', async (req) => {
  await unlinkProject(req.params.project);
  return { ok: true };
});

app.post<{ Body: { name?: string; template?: string } }>('/api/projects', async (req) => {
  const name = (req.body?.name ?? '').trim();
  checkNewName(name);
  const dir = resolve(PROJECTS_DIR, name);
  const templateId = typeof req.body?.template === 'string' ? req.body.template : 'article';
  const tpl = Object.hasOwn(TEMPLATES, templateId) ? TEMPLATES[templateId] : undefined;
  if (!tpl) throw new HttpError(400, 'Unknown template');
  if (tpl.dir) await cp(join(TEMPLATES_DIR, tpl.dir), dir, { recursive: true, errorOnExist: true, force: false });
  for (const [path, content] of Object.entries(tpl.files ?? {})) {
    const full = safeJoin(dir, path);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, content, 'utf8');
  }
  return { name };
});

/** The main file: the one chosen in settings, else main.tex, else the first .tex file. */
async function mainFile(dir: string, files?: FileEntry[]): Promise<string | null> {
  files ??= await listFiles(dir);
  const cfg = await readConfig(dir);
  return (
    (cfg.main && files.some((f) => f.path === cfg.main) ? cfg.main : null) ??
    files.find((f) => f.path === 'main.tex')?.path ??
    files.find((f) => f.path.endsWith('.tex'))?.path ??
    null
  );
}

registerGoogle(app, (dir) => mainFile(dir));
registerPaperpal(app, requireTexMain);

app.get<P>('/api/projects/:project/files', async (req) => {
  const dir = projectDir(req.params.project);
  const { files, folders } = await scanProject(dir);
  // dir: where the project is on disk ("Show in file manager")
  return { files, folders, main: await mainFile(dir, files), dir };
});

app.put<P & { Body: ProjectConfig }>('/api/projects/:project/config', async (req) => {
  const dir = projectDir(req.params.project);
  const cfg = await readConfig(dir);
  if (req.body?.main !== undefined) {
    const { rel, full } = requireTexMain(dir, req.body.main);
    const st = await stat(full).catch(() => null);
    if (!st || !st.isFile()) throw new HttpError(404, 'File not found');
    cfg.main = rel;
  }
  await writeConfig(dir, cfg);
  return cfg;
});

// --- Files ---------------------------------------------------------------

app.get<PF & { Querystring: { download?: string } }>('/api/projects/:project/file', async (req, reply) => {
  const dir = projectDir(req.params.project);
  const { full } = projectPath(dir, req.query.path);
  const st = await stat(full).catch(() => null);
  if (!st || !st.isFile()) throw new HttpError(404, 'File not found');
  const ext = extname(full).toLowerCase();
  if (req.query.download) {
    reply
      .type(MIME[ext] ?? (TEXT_EXT.has(ext) ? 'text/plain; charset=utf-8' : 'application/octet-stream'))
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(basename(full))}`);
    return reply.send(createReadStream(full));
  }
  if (TEXT_EXT.has(ext)) return { content: await readTextFile(full) };
  reply
    .type(MIME[ext] ?? 'application/octet-stream')
    .header('Cache-Control', 'no-cache')
    .header('X-Content-Type-Options', 'nosniff')
    .header('Content-Security-Policy', "default-src 'none'; sandbox");
  return reply.send(createReadStream(full));
});

app.put<PF & { Body: { content: string; create?: boolean; ifMatch?: string } }>('/api/projects/:project/file', async (req, reply) => {
  const dir = projectDir(req.params.project);
  if (typeof req.body?.content !== 'string') throw new HttpError(400, 'content is required');
  const { rel, full } = projectPath(dir, req.query.path);
  const st = await stat(full).catch(() => null);
  if (st && !st.isFile()) throw new HttpError(400, 'Not a file');
  if (req.body.create && st) throw new HttpError(409, 'A file with this name already exists');
  if (!st) checkNewPath(rel);
  await mkdir(dirname(full), { recursive: true });
  await history(() => keepOriginal(dir, rel, full));
  // Re-check create and ifMatch right before writing without an async pause in between,
  // so neither concurrent creates nor Drive sync writes in this process can be clobbered.
  if (req.body.create && existsSync(full)) throw new HttpError(409, 'A file with this name already exists');
  const existingBuf = existsSync(full) ? readFileSync(full) : null;
  if (typeof req.body.ifMatch === 'string' && existingBuf !== null) {
    const now = createHash('sha1').update(toLF(decodeText(existingBuf))).digest('hex');
    if (now !== req.body.ifMatch) return reply.code(409).send({ error: 'The file changed on disk', changed: true });
  }
  // The editor's text has \n line ends; a file with \r\n keeps them.
  writeTextFile(dir, rel, req.body.content, undefined, existingBuf);
  noteSave(dir, rel);
  await history(() => recordVersion(dir, rel, toLF(req.body.content)));
  return { ok: true };
});

/** History is a safety net: a failure there must not fail the save. */
async function history(fn: () => Promise<unknown>) {
  try {
    await fn();
  } catch (e) {
    app.log.warn(e, 'file history');
  }
}

// --- File history ------------------------------------------------------------

app.get<PF>('/api/projects/:project/history', async (req) => {
  const dir = projectDir(req.params.project);
  const { rel } = projectPath(dir, req.query.path);
  return { versions: await listVersions(dir, rel) };
});

app.get<PF & { Querystring: { id?: string } }>('/api/projects/:project/history/version', async (req) => {
  const dir = projectDir(req.params.project);
  const { rel } = projectPath(dir, req.query.path);
  return { content: await readVersion(dir, rel, req.query.id ?? '') };
});

/**
 * Saves a version on request ("manual"), the text a restore ("restore") or a change across the
 * project ("replace") is about to replace, or a text the editor couldn't merge with Google Drive's
 * version ("conflict").
 */
app.post<PF & { Body: { content?: string; kind?: string } }>('/api/projects/:project/history', async (req) => {
  const dir = projectDir(req.params.project);
  const { rel, full } = projectPath(dir, req.query.path);
  if (typeof req.body?.content !== 'string') throw new HttpError(400, 'content is required');
  const kind = req.body.kind === 'restore' || req.body.kind === 'conflict' || req.body.kind === 'replace' ? req.body.kind : 'manual';
  await keepOriginal(dir, rel, full);
  return { id: await recordVersion(dir, rel, req.body.content, kind) };
});

app.post<PF & { Body: Buffer }>('/api/projects/:project/upload', async (req) => {
  const dir = projectDir(req.params.project);
  if (!Buffer.isBuffer(req.body)) throw new HttpError(400, 'File content is required');
  const { rel, full } = projectPath(dir, req.query.path);
  const st = await stat(full).catch(() => null);
  if (st && !st.isFile()) throw new HttpError(400, 'Not a file');
  if (!st) checkNewPath(rel);
  await mkdir(dirname(full), { recursive: true });
  await writeFile(full, req.body);
  return { ok: true, size: req.body.length };
});

/** Source and target of a rename or copy (a file or a folder), checked. */
async function fromTo(dir: string, body: { from?: string; to?: string } | undefined) {
  const { rel: fromRel, full: from } = projectPath(dir, body?.from);
  const { rel: toRel, full: to } = projectPath(dir, body?.to);
  const st = await stat(from).catch(() => null);
  if (!st) throw new HttpError(404, 'File or folder not found');
  checkNewPath(toRel);
  const isDir = st.isDirectory();
  if (isDir && !samePath(to, from) && isInside(to, from)) throw new HttpError(400, "A folder can't go inside itself");
  return { fromRel, toRel, from, to, isDir };
}

app.post<P & { Body: { from?: string; to?: string } }>('/api/projects/:project/rename', async (req) => {
  const dir = projectDir(req.params.project);
  const { fromRel, toRel, from, to, isDir } = await fromTo(dir, req.body);
  if (from === to) return { ok: true };
  // On Windows "Fig.PNG" → "fig.png" is the same file, so it exists already; allow that rename.
  if (existsSync(to) && !samePath(from, to)) throw new HttpError(409, 'A file or folder with that name already exists at the target');
  // A folder's files keep their history and the main-file setting when it moves.
  const moved = isDir ? (await listFiles(from)).map((f) => `${fromRel}/${f.path}`) : [fromRel];
  const target = (p: string) => toRel + p.slice(fromRel.length);
  // The main file may be chosen by name ("main.tex") rather than set; it stays the main file when moved.
  const main = await mainFile(dir);
  await mkdir(dirname(to), { recursive: true });
  await rename(from, to);
  for (const p of moved) await history(() => moveHistory(dir, p, target(p)));
  await moveNotes(dir, moved.map((p) => [p, target(p)])).catch((e) => app.log.warn(e, 'notes'));
  if (main && moved.includes(main)) await writeConfig(dir, { ...(await readConfig(dir)), main: target(main) });
  return { ok: true };
});

/** Copies a file or a whole folder ("Duplicate"). */
app.post<P & { Body: { from?: string; to?: string } }>('/api/projects/:project/copy', async (req) => {
  const dir = projectDir(req.params.project);
  const { from, to } = await fromTo(dir, req.body);
  if (existsSync(to)) throw new HttpError(409, 'A file or folder with that name already exists');
  await mkdir(dirname(to), { recursive: true });
  await cp(from, to, { recursive: true, errorOnExist: true, force: false });
  return { ok: true };
});

app.post<PF>('/api/projects/:project/folder', async (req) => {
  const dir = projectDir(req.params.project);
  const { rel, full } = projectPath(dir, req.query.path);
  if (existsSync(full)) throw new HttpError(409, 'A file or folder with this name already exists');
  checkNewPath(rel);
  await mkdir(full, { recursive: true });
  return { ok: true };
});

/** An empty folder is removed; one with files goes to .syntex/trash whole, like a deleted file. */
app.delete<PF>('/api/projects/:project/folder', async (req) => {
  const dir = projectDir(req.params.project);
  const { rel, full } = projectPath(dir, req.query.path);
  const st = await stat(full).catch(() => null);
  if (!st) throw new HttpError(404, 'Folder not found');
  if (!st.isDirectory()) throw new HttpError(400, 'Not a folder');
  if (!(await readdir(full)).length) {
    await rmdir(full);
    return { ok: true };
  }
  return { ok: true, trashedAs: await toTrash(dir, rel, full) };
});

/** Moves a file or folder to the project's .syntex/trash; returns where it went (project-relative). */
async function toTrash(dir: string, rel: string, full: string): Promise<string> {
  const trash = join(dir, '.syntex', 'trash');
  await mkdir(trash, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const target = join(trash, `${stamp}_${rel.replace(/[\\/]/g, '__')}`);
  await rename(full, target);
  return relative(dir, target).split(sep).join('/');
}

/** Deleted files aren't removed permanently; they're moved to .syntex/trash. */
app.delete<PF>('/api/projects/:project/file', async (req) => {
  const dir = projectDir(req.params.project);
  const { rel, full } = projectPath(dir, req.query.path);
  const st = await stat(full).catch(() => null);
  if (!st || !st.isFile()) throw new HttpError(404, 'File not found');
  return { ok: true, trashedAs: await toTrash(dir, rel, full) };
});

// --- Journal conversion ---------------------------------------------------

app.get('/api/journals', async () =>
  JOURNALS.map((j) => ({
    id: j.id,
    name: j.name,
    publisher: j.publisher,
    articleType: j.articleType,
    options: j.options,
    sources: j.sources,
  })),
);

type ConvertBody = {
  journal?: string;
  main?: string;
  options?: ConvertOptions;
  overwrite?: boolean;
  /** "folder": a copy next to the project (default); "file": a new .tex file; "replace": over the main file */
  target?: 'folder' | 'file' | 'replace';
  file?: string;
};

app.post<P & { Body: ConvertBody }>('/api/projects/:project/convert/preview', async (req) => {
  const dir = projectDir(req.params.project);
  const main = req.body?.main ?? 'main.tex';
  return previewConversion(req.params.project, dir, main, req.body?.journal ?? '', req.body?.options ?? {});
});

app.post<P & { Body: ConvertBody }>('/api/projects/:project/convert', async (req) => {
  const dir = projectDir(req.params.project);
  const main = req.body?.main ?? 'main.tex';
  const { journal = '', options = {}, overwrite, target, file } = req.body ?? {};
  if (target === 'file' || target === 'replace') {
    if (target === 'file' && typeof file !== 'string') throw new HttpError(400, 'file is required');
    return convertInPlace(dir, main, journal, options, target === 'file' ? requirePath(file) : undefined, !!overwrite);
  }
  return convertProject(req.params.project, dir, main, journal, options, !!overwrite);
});

// --- AI (Claude API) ---------------------------------------------------------

app.get('/api/ai/status', async () => ({
  providers: await credentialSources(),
  models: await getModels(),
  catalog: MODELS.map(({ id, provider, name, price, note, freeTier }) => ({ id, provider, name, price, note, freeTier })),
  defaultModel: DEFAULT_MODEL,
  routes: await getRoutes(),
  /** Where the key for paper searches comes from */
  openAlex: (await getOpenAlexKey())?.source ?? null,
  /** Where the keys are kept (%APPDATA%\SynTeX on Windows, ~/.config/syntex elsewhere) */
  settingsFile: settingsFile(),
  slots: AI_SLOTS,
}));

/** API model or coding agent for one AI option */
app.put<{ Body: { slot?: string; route?: unknown } }>('/api/ai/routes', async (req) => {
  await setRoute(req.body?.slot ?? '', req.body?.route);
  return { routes: await getRoutes() };
});

app.put<{ Body: Record<string, string> }>('/api/ai/models', async (req) => {
  await setModels(req.body ?? {});
  return { models: await getModels() };
});

app.put<{ Body: { provider?: Provider; key?: string | null } }>('/api/ai/key', async (req) => {
  const provider = req.body?.provider ?? 'anthropic';
  if (!PROVIDERS.includes(provider)) throw new HttpError(400, `Unknown AI provider: ${provider}`);
  const key = req.body?.key ? normalizeApiKey(provider, req.body.key) : null;
  if (key && provider !== 'anthropic') await checkApiKey(provider, key);
  await setApiKey(provider, key);
  return { providers: await credentialSources() };
});

/** The key for paper searches; none removes it */
app.put<{ Body: { key?: string | null } }>('/api/literature/key', async (req) => {
  const key = req.body?.key;
  await saveOpenAlexKey(typeof key === 'string' && key.trim() ? await checkOpenAlexKey(key) : null);
  return { source: (await getOpenAlexKey())?.source ?? null };
});

app.post<{ Body: FixInput }>('/api/ai/fix', async (req) => {
  const b = req.body;
  if (!b?.path || typeof b.content !== 'string' || !Array.isArray(b.diagnostics)) throw new HttpError(400, 'Incomplete request');
  try {
    return await fixCompileError(b);
  } catch (e) {
    throw aiError(e);
  }
});

/** A word clicked in the PDF, translated and defined in its sentence */
app.post<{ Body: { word?: string; context?: string; target?: string } }>('/api/ai/word', async (req) => {
  try {
    return await explainWord(req.body ?? {});
  } catch (e) {
    throw aiError(e);
  }
});

/** Text selected in the PDF, translated and explained */
app.post<{ Body: { text?: string; target?: string } }>('/api/ai/passage', async (req) => {
  try {
    return await explainPassage(req.body ?? {});
  } catch (e) {
    throw aiError(e);
  }
});

/** The project's text files, for a writing-assistant instruction that may refer to them or a question about them. */
async function aiContext(project: string, file: string | undefined, instruction: string, question = false) {
  const dir = projectDir(project);
  const all = await listFiles(dir);
  const text = all.filter((f) => f.type === 'text' && f.size < 2_000_000);
  const files = (
    await Promise.all(text.map(async (f) => ({ path: f.path, text: await readTextFile(join(dir, f.path)).catch(() => null) })))
  ).filter((f): f is ProjectFile => f.text !== null);
  const binaries = question ? all.filter((f) => f.type !== 'text').map((f) => f.path) : undefined;
  return projectContext(files, { current: file, instruction, question, binaries });
}

/** Sends events as they come, one JSON object per line (… delta / done / error). */
async function sendEvents(reply: FastifyReply, gen: AsyncGenerator<{ t: string }>) {
  // The page may go away before anything reads the stream below, and nobody would end `gen` then:
  // an agent's project would stay "being worked on".
  const end = () => void gen.return(undefined).catch(() => {});
  if (reply.raw.destroyed) end();
  reply.raw.on('close', end);
  let first: IteratorResult<{ t: string }>;
  try {
    first = await gen.next(); // validation and connection errors come back as HTTP errors
  } catch (e) {
    throw aiError(e);
  }
  async function* lines() {
    try {
      if (!first.done) yield JSON.stringify(first.value) + '\n';
      for await (const ev of gen) yield JSON.stringify(ev) + '\n';
    } catch (e) {
      yield JSON.stringify({ t: 'error', message: aiError(e).message }) + '\n';
    }
  }
  reply.header('content-type', 'application/x-ndjson; charset=utf-8').header('cache-control', 'no-cache');
  return reply.send(Readable.from(lines()));
}

app.post<{ Body: Omit<RewriteInput, 'context'> & { project?: string; file?: string } }>('/api/ai/rewrite', async (req, reply) => {
  const { project, file, ...body } = req.body ?? ({} as RewriteInput);
  let context: ProjectContext | undefined;
  if (project && body.action === 'custom' && body.instruction?.trim()) {
    try {
      context = await aiContext(project, file, body.instruction);
    } catch {
      context = undefined; // the instruction still works on the selection alone
    }
  }
  const closed = new AbortController();
  reply.raw.on('close', () => closed.abort());
  return sendEvents(reply, rewrite({ ...body, context }, closed.signal));
});

/** A question about the project; the AI reads its files and changes nothing. */
app.post<{ Body: Omit<AskInput, 'context'> & { project?: string; file?: string } }>('/api/ai/ask', async (req, reply) => {
  const { project, file, question, history, selection, pdf } = req.body ?? {};
  if (!project) throw new HttpError(400, 'Open a project first.');
  // A file named in an earlier question is still the subject of a follow-up
  const asked = [...recentTurns(history).map((h) => h.question), question].join('\n');
  const context = await aiContext(project, file, asked, true);
  const closed = new AbortController();
  reply.raw.on('close', () => closed.abort());
  return sendEvents(reply, ask({ question, history, selection, pdf, context }, closed.signal));
});

/** The project's files as they are now, to find what an agent changed. */
async function projectSnapshot(dir: string): Promise<Snapshot> {
  const snap: Snapshot = { text: new Map(), other: new Map() };
  await Promise.all(
    (await listFiles(dir)).map(async (f) => {
      const text = f.type === 'text' && f.size < 2_000_000 ? await readTextFile(join(dir, f.path)).catch(() => null) : null;
      if (text !== null) snap.text.set(f.path, text);
      else snap.other.set(f.path, `${f.size} ${f.mtime}`);
    }),
  );
  return snap;
}

/**
 * A message to a coding agent that works on the project's files. Like the terminal, only for
 * SynTeX's own page.
 */
app.post<P & { Body: ChatInput }>('/api/projects/:project/ai/agent', async (req, reply) => {
  if (!isSameOrigin(req.headers.origin, req.headers.host)) throw new HttpError(403, 'Agents can only be used from SynTeX itself');
  const dir = projectDir(req.params.project);
  const closed = new AbortController();
  reply.raw.on('close', () => closed.abort());
  return sendEvents(reply, agentChat(dir, req.body ?? {}, () => projectSnapshot(dir), closed.signal));
});

app.post<P>('/api/projects/:project/ai/agent/stop', async (req) => {
  stopChat(projectDir(req.params.project));
  return { ok: true };
});

/** Puts back the files an agent's run changed. */
app.post<P & { Body: { run?: string } }>('/api/projects/:project/ai/agent/undo', async (req) =>
  undoChat(projectDir(req.params.project), String(req.body?.run ?? '')),
);

app.post<P & { Body: { journal?: string; main?: string } }>('/api/projects/:project/ai/review', async (req) => {
  const dir = projectDir(req.params.project);
  const j = getJournal(req.body?.journal ?? '');
  const { draft, fullBody, checks } = await analyse(dir, req.body?.main ?? 'main.tex', j, {});
  try {
    return await reviewForJournal(j, draft, fullBody, checks);
  } catch (e) {
    throw aiError(e);
  }
});

// --- Derleme -------------------------------------------------------------

app.post<P & { Body: { main?: string } }>('/api/projects/:project/compile', async (req) => {
  const dir = projectDir(req.params.project);
  const { rel: main, full } = requireTexMain(dir, req.body?.main);
  const st = await stat(full).catch(() => null);
  if (!st || !st.isFile()) throw new HttpError(404, `${main} not found`);
  // A project shared with Google Drive: send pending changes and fetch everyone's latest text first.
  const syncWarning = await flushBeforeCompile(dir);
  return { ...(await compile(dir, main)), ...(syncWarning ? { syncWarning } : {}) };
});

app.get<P & { Querystring: { main?: string; download?: string } }>('/api/projects/:project/pdf', async (req, reply) => {
  const dir = projectDir(req.params.project);
  const { rel: main } = requireTexMain(dir, req.query.main);
  await whenCompiled(dir);
  const pdfName = basename(main).replace(/\.tex$/i, '.pdf');
  const full = buildOutput(dir, main, '.pdf');
  const built = await stat(full).catch(() => null);
  if (!built) throw new HttpError(404, 'No PDF yet; compile first');
  // Tells the interface whether the paper changed since (with Auto on, it then compiles when opened)
  reply.header('Last-Modified', built.mtime.toUTCString());
  reply.header('Content-Type', 'application/pdf').header('Cache-Control', 'no-store').header('X-Content-Type-Options', 'nosniff');
  if (req.query.download) {
    // "main.pdf" says little once saved elsewhere; name it after the project instead.
    const name = pdfName.toLowerCase() === 'main.pdf' ? `${req.params.project}.pdf` : pdfName;
    reply.header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(name)}`);
  }
  return reply.send(createReadStream(full));
});

/** "Save PDF": the compiled PDF into the project folder, named after the project; replaces the previous one. */
app.post<P & { Body: { main?: string } }>('/api/projects/:project/pdf/save', async (req) => {
  const dir = projectDir(req.params.project);
  const { rel: main } = requireTexMain(dir, req.body?.main);
  await whenCompiled(dir);
  const pdfName = basename(main).replace(/\.tex$/i, '.pdf');
  const built = buildOutput(dir, main, '.pdf');
  if (!existsSync(built)) throw new HttpError(404, 'No PDF yet; compile first');
  // "main.pdf" says little once it's shared; name it after the project instead
  const name = pdfName.toLowerCase() === 'main.pdf' ? `${req.params.project}.pdf` : pdfName;
  checkNewPath(name);
  await copyFile(built, safeJoin(dir, name));
  return { path: name, full: join(dir, name) };
});

// --- Submission package ---------------------------------------------------------

type PackageBody = { main?: string; options?: PackageOptions };
const pathsOf = async (dir: string) => (await listFiles(dir)).map((f) => f.path);

/** What would go into the package, and what's wrong with it; nothing is written. */
app.post<P & { Body: PackageBody }>('/api/projects/:project/submission/check', async (req) => {
  const dir = projectDir(req.params.project);
  const { data: _data, ...plan } = buildPackage(
    dir,
    req.params.project,
    requirePath(req.body?.main),
    await pathsOf(dir),
    req.body?.options ?? {},
    { readData: false },
  );
  return plan;
});

app.post<P & { Body: PackageBody }>('/api/projects/:project/submission', async (req) => {
  const dir = projectDir(req.params.project);
  await flushBeforeCompile(dir);
  return createPackage(dir, req.params.project, requirePath(req.body?.main), () => pathsOf(dir), req.body?.options ?? {});
});

// --- Co-authors' notes -----------------------------------------------------------

app.get<P>('/api/projects/:project/notes', async (req) => ({ events: await readNotes(projectDir(req.params.project)) }));

app.post<P & { Body: NewNoteEvent }>('/api/projects/:project/notes', async (req) => {
  if (!req.body || typeof req.body !== 'object') throw new HttpError(400, 'A note is required');
  return addNote(projectDir(req.params.project), req.body);
});

// --- Checking citations against the cited papers ------------------------------------

app.get<P & { Querystring: { main?: string } }>('/api/projects/:project/citations', async (req) => {
  const dir = projectDir(req.params.project);
  const { files, folders } = await scanProject(dir);
  return citationState(dir, requirePath(req.query.main), files, folders);
});

/** The text of a PDF, as the interface read it */
app.put<P & { Body: Parameters<typeof keepText>[1] }>('/api/projects/:project/citations/text', async (req) => keepText(projectDir(req.params.project), req.body));

app.put<P & { Body: { key?: string; path?: string | null } }>('/api/projects/:project/citations/pdf', async (req) => {
  await choosePdf(projectDir(req.params.project), req.body?.key, req.body?.path);
  return { ok: true };
});

/** Runs an AI task that ends when the page goes away or its Stop button is pressed. */
async function untilClosed<T>(reply: FastifyReply, task: (signal: AbortSignal) => Promise<T>): Promise<{ result: T }> {
  const closed = new AbortController();
  reply.raw.on('close', () => closed.abort());
  try {
    return { result: await task(closed.signal) };
  } catch (e) {
    throw aiError(e);
  }
}

/** Checks one source at every place it's cited. */
app.post<P & { Body: CheckInput }>('/api/projects/:project/citations/check', async (req, reply) => {
  const dir = projectDir(req.params.project);
  return untilClosed(reply, (signal) => checkCitation(dir, req.body, signal));
});

/** Statements that need a source and have none */
app.post<P & { Body: { main?: string; sentences?: string[] } }>('/api/projects/:project/citations/claims', async (req, reply) => {
  const dir = projectDir(req.params.project);
  return untilClosed(reply, (signal) => checkClaims(dir, req.body, signal));
});
app.put<P & { Body: { sentence?: string; fine?: boolean } }>('/api/projects/:project/citations/fine', async (req) => {
  await markFine(projectDir(req.params.project), req.body?.sentence, req.body?.fine);
  return { ok: true };
});

/** Papers that may be a better source for a citation */
app.post<P & { Body: SuggestInput }>('/api/projects/:project/citations/suggest', async (req, reply) => untilClosed(reply, (signal) => suggestSources(req.body, signal)));

/** Whether one of them says what the sentence says */
app.post<P & { Body: Parameters<typeof judgeSource>[1] }>('/api/projects/:project/citations/judge', async (req, reply) => {
  const dir = projectDir(req.params.project);
  return untilClosed(reply, (signal) => judgeSource(dir, req.body, signal));
});

/** A free PDF of a paper from the internet; the interface checks that it's the right one before it's kept. */
app.post<{ Body: WorkId & { skip?: string[] } }>('/api/literature/pdf', async (req, reply) => {
  const { doi, eprint, title, skip } = req.body ?? {};
  const text = (v: unknown) => (typeof v === 'string' ? v.slice(0, 2000) : undefined);
  const closed = new AbortController();
  reply.raw.on('close', () => closed.abort());
  const { data, url } = await openPdf({ doi: text(doi), eprint: text(eprint), title: text(title) }, Array.isArray(skip) ? skip.filter((s) => typeof s === 'string') : [], closed.signal);
  return reply.header('Content-Type', 'application/pdf').header('Cache-Control', 'no-store').header('X-Content-Type-Options', 'nosniff').header('X-Pdf-Url', new URL(url).href).send(data);
});

/** One reference compared with what its publisher registered */
app.post<{ Body: Partial<BibWork> }>('/api/literature/check', async (req) => {
  const names = ['type', 'doi', 'eprint', 'title', 'author', 'year', 'journal', 'volume', 'pages'] as const;
  return checkOnline(Object.fromEntries(names.map((n) => [n, String(req.body?.[n] ?? '').slice(0, 5000)])) as unknown as BibWork);
});

/** Quantities given differently in different places of these documents */
app.post<P & { Body: { documents?: string[] } }>('/api/projects/:project/numbers', async (req, reply) => {
  const dir = projectDir(req.params.project);
  const documents = req.body?.documents;
  if (!Array.isArray(documents) || !documents.length) throw new HttpError(400, 'documents are required');
  const mains = documents.slice(0, 10).map(requirePath);
  const paths = await pathsOf(dir);
  return untilClosed(reply, (signal) => checkNumbers(dir, mains, paths, signal));
});

// --- Marked changes -------------------------------------------------------------

/** Saved versions of the paper's files, to compare the current text with */
app.get<P & { Querystring: { main?: string } }>('/api/projects/:project/changes', async (req) => {
  const dir = projectDir(req.params.project);
  return { points: await changePoints(dir, requirePath(req.query.main), await pathsOf(dir)) };
});

function compareWith(body: { time?: number; file?: string } | undefined): CompareWith {
  const { time, file } = body ?? {};
  if (file) return { file: requirePath(file) };
  if (typeof time === 'number' && Number.isFinite(time)) return { time };
  throw new HttpError(400, 'time or file is required');
}

app.post<P & { Body: { main?: string; time?: number; file?: string } }>('/api/projects/:project/changes', async (req) => {
  const dir = projectDir(req.params.project);
  const against = compareWith(req.body);
  const { tex: _tex, ...result } = await changesPdf(dir, req.params.project, requirePath(req.body?.main), await pathsOf(dir), against);
  return result;
});

// --- Answering the referees -----------------------------------------------------

/** What was done so far, kept for the next time the dialog opens */
app.get<P>('/api/projects/:project/response', async (req) => ({ state: await savedResponse(projectDir(req.params.project)) }));
app.put<P & { Body: { state?: unknown } }>('/api/projects/:project/response', async (req) => {
  await saveResponse(projectDir(req.params.project), req.body?.state);
  return { ok: true };
});

app.post<P & { Body: { text?: string } }>('/api/projects/:project/response/split', async (req, reply) => {
  projectDir(req.params.project);
  return untilClosed(reply, (signal) => splitComments(req.body?.text, signal));
});

/** The paragraphs changed since the version the referees read */
app.post<P & { Body: { main?: string; time?: number; file?: string } }>('/api/projects/:project/response/changes', async (req) => {
  const dir = projectDir(req.params.project);
  return { changes: await paperChanges(dir, requirePath(req.body?.main), await pathsOf(dir), compareWith(req.body)) };
});

app.post<P & { Body: { main?: string; comments?: RefereeComment[]; changes?: PaperChange[] } }>('/api/projects/:project/response/draft', async (req, reply) => {
  const dir = projectDir(req.params.project);
  const main = requirePath(req.body?.main);
  const paths = await pathsOf(dir);
  return untilClosed(reply, (signal) => draftReplies(dir, { ...req.body, main }, paths, signal));
});

app.post<P & { Body: { main?: string; items?: LetterItem[]; changes?: PaperChange[] } }>('/api/projects/:project/response/letter', async (req) => {
  const dir = projectDir(req.params.project);
  return makeLetter(dir, requirePath(req.body?.main), await pathsOf(dir), req.body ?? {}, async (path, text) => {
    checkNewPath(path);
    writeTextFile(dir, path, text);
    noteSave(dir, path);
    await history(() => recordVersion(dir, path, text));
  });
});

// --- SyncTeX: PDF ↔ source ------------------------------------------------------

async function syncData(project: string, main = 'main.tex') {
  const dir = projectDir(project);
  // Tectonic writes the file while it compiles: read it once the compile is done.
  await whenCompiled(dir);
  const data = await loadSynctex(buildOutput(dir, main, '.synctex.gz'), dir);
  if (!data) throw new HttpError(404, 'No SyncTeX data; compile first.');
  return data;
}

app.get<P & { Querystring: { main?: string; file?: string; line?: string } }>(
  '/api/projects/:project/synctex/forward',
  async (req) => {
    const line = Number(req.query.line);
    if (!req.query.file || !Number.isInteger(line) || line < 1) throw new HttpError(400, 'file and line are required');
    const data = await syncData(req.params.project, req.query.main);
    return { boxes: forwardSearch(data, req.query.file, line) };
  },
);

app.get<P & { Querystring: { main?: string; page?: string; x?: string; y?: string } }>(
  '/api/projects/:project/synctex/inverse',
  async (req) => {
    const [page, x, y] = [req.query.page, req.query.x, req.query.y].map(Number);
    if (![page, x, y].every(Number.isFinite)) throw new HttpError(400, 'page, x and y are required');
    const data = await syncData(req.params.project, req.query.main);
    const result = inverseSearch(data, page, x, y);
    if (result) {
      // TeX sometimes records the blank line ending a paragraph (\maketitle, bibliography): move up to a non-blank line
      try {
        const lines = (await readTextFile(safeJoin(projectDir(req.params.project), result.file))).split('\n');
        while (result.line > 1 && !lines[result.line - 1]?.trim()) result.line--;
      } catch {
        /* if the file can't be read, return the line as is */
      }
    }
    return { result };
  },
);

// In production this server also serves the built interface.
if (existsSync(WEB_DIST)) {
  await app.register(fastifyStatic, { root: WEB_DIST });
}

export interface StartOptions {
  /** With 0, the OS picks a free port (as the desktop app does). */
  port?: number;
  host?: string;
}

/** Starts the server and returns the address it listens on (e.g. http://127.0.0.1:3001). */
export async function startServer({ port = PORT, host = HOST }: StartOptions = {}): Promise<string> {
  await app.listen({ port, host });
  // Keeps projects in Google Drive when that's turned on, and syncs linked ones nobody has open.
  startBackup((dir) => mainFile(dir));
  const addr = app.server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;
  return `http://${host}:${actualPort}`;
}

export async function stopServer() {
  // Changes not yet in Google Drive go out first (at most 10 seconds).
  await flushAllEngines();
  stopAllEngines();
  stopBackup();
  stopCompiles();
  stopTerminals();
  app.server.closeIdleConnections?.();
  await app.close();
}

/** Before quitting: sends what Google Drive doesn't have yet (at most `timeoutMs`). */
export const flushDrive = (timeoutMs?: number) => flushAllEngines(timeoutMs);

export { PROJECTS_DIR };
/** The desktop app registers electron-updater here where the installed app can update itself. */
export { setReleaseInstaller } from './update.ts';
