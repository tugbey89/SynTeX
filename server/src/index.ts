import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import { createReadStream, existsSync } from 'node:fs';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, extname, join, relative, sep } from 'node:path';
import { compile, findTectonic, tectonicVersion } from './compiler.ts';
import { BUILD_SUBDIR, HttpError, PROJECTS_DIR, WEB_DIST, projectDir, safeJoin } from './paths.ts';

const PORT = Number(process.env.SYNTEX_PORT ?? 3001);
const HOST = '127.0.0.1'; // yalnızca bu bilgisayardan erişilebilir

const TEXT_EXT = new Set(['.tex', '.bib', '.cls', '.sty', '.bst', '.txt', '.md', '.csv', '.json']);

const app = Fastify({ logger: { level: 'warn' }, bodyLimit: 20 * 1024 * 1024 });

app.setErrorHandler((err: Error & { statusCode?: number }, _req, reply) => {
  const status = err instanceof HttpError ? err.status : (err.statusCode ?? 500);
  if (status >= 500) app.log.error(err);
  reply.status(status).send({ error: err.message });
});

interface FileEntry {
  path: string;
  type: 'text' | 'binary';
  size: number;
}

async function listFiles(dir: string, base = dir): Promise<FileEntry[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const out: FileEntry[] = [];
  for (const e of entries) {
    if (e.name.startsWith('.')) continue; // .syntex, .git vb.
    const full = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await listFiles(full, base)));
    else if (e.isFile()) {
      const s = await stat(full);
      out.push({
        path: relative(base, full).split(sep).join('/'),
        type: TEXT_EXT.has(extname(e.name).toLowerCase()) ? 'text' : 'binary',
        size: s.size,
      });
    }
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

type P = { Params: { project: string } };
type PF = P & { Querystring: { path?: string } };

app.get('/api/status', async () => {
  const bin = findTectonic();
  return { tectonic: bin ? tectonicVersion(bin) : null, projectsDir: PROJECTS_DIR };
});

app.get('/api/projects', async () => {
  await mkdir(PROJECTS_DIR, { recursive: true });
  const entries = await readdir(PROJECTS_DIR, { withFileTypes: true });
  return entries.filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name);
});

app.get<P>('/api/projects/:project/files', async (req) => {
  const dir = projectDir(req.params.project);
  const files = await listFiles(dir);
  const main = files.find((f) => f.path === 'main.tex')?.path ?? files.find((f) => f.path.endsWith('.tex'))?.path ?? null;
  return { files, main };
});

app.get<PF>('/api/projects/:project/file', async (req, reply) => {
  const dir = projectDir(req.params.project);
  if (!req.query.path) throw new HttpError(400, 'path gerekli');
  const full = safeJoin(dir, req.query.path);
  if (!existsSync(full)) throw new HttpError(404, 'Dosya bulunamadı');
  if (TEXT_EXT.has(extname(full).toLowerCase())) {
    return { content: await readFile(full, 'utf8') };
  }
  return reply.send(createReadStream(full));
});

app.put<PF & { Body: { content: string } }>('/api/projects/:project/file', async (req) => {
  const dir = projectDir(req.params.project);
  if (!req.query.path) throw new HttpError(400, 'path gerekli');
  if (typeof req.body?.content !== 'string') throw new HttpError(400, 'content gerekli');
  const full = safeJoin(dir, req.query.path);
  await mkdir(dirname(full), { recursive: true });
  await writeFile(full, req.body.content, 'utf8');
  return { ok: true };
});

app.post<P & { Body: { main?: string } }>('/api/projects/:project/compile', async (req) => {
  const dir = projectDir(req.params.project);
  const main = req.body?.main ?? 'main.tex';
  safeJoin(dir, main);
  return compile(dir, main);
});

app.get<P & { Querystring: { main?: string } }>('/api/projects/:project/pdf', async (req, reply) => {
  const dir = projectDir(req.params.project);
  const main = (req.query.main ?? 'main.tex').replace(/\.tex$/, '.pdf');
  const full = safeJoin(join(dir, BUILD_SUBDIR), main.split('/').pop()!);
  if (!existsSync(full)) throw new HttpError(404, 'Henüz PDF yok, önce derle');
  reply.header('Content-Type', 'application/pdf').header('Cache-Control', 'no-store');
  return reply.send(createReadStream(full));
});

// Üretim modunda derlenmiş arayüzü de bu sunucu verir.
if (existsSync(WEB_DIST)) {
  await app.register(fastifyStatic, { root: WEB_DIST });
}

await app.listen({ port: PORT, host: HOST });
console.log(`SynTeX sunucusu: http://${HOST}:${PORT}`);
console.log(`Projeler klasörü: ${PROJECTS_DIR}`);
console.log(findTectonic() ? 'Tectonic bulundu.' : 'UYARI: Tectonic bulunamadı, derleme çalışmayacak.');
