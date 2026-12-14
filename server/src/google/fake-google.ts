// A small in-memory stand-in for Google's OAuth, Drive v3 and Docs v1 APIs, for tests.
// Docs revisions are kept so writeControl.targetRevisionId behaves like Google's: the request is
// applied to that revision and merged with what was written since (here with merge3), and a
// revision that's too old is refused with 400.
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { createHash } from 'node:crypto';
import { merge3 } from '../../../shared/merge.ts';
import { DOC_MIME, FOLDER_MIME } from './config.ts';

interface FakeFile {
  id: string;
  name: string;
  mimeType: string;
  parents: string[];
  trashed: boolean;
  version: number;
  data?: Buffer;
  /** Docs: text and its revisions */
  text?: string;
  revs?: { id: string; text: string }[];
  /** Public custom properties */
  properties?: Record<string, string>;
}

export interface FakeGoogle {
  url: string;
  files: Map<string, FakeFile>;
  /** Revisions further back than this are refused (like Google's "too old"). */
  maxRevisionAge: number;
  requests: string[];
  tokenRequests: Record<string, string>[];
  /** Files this account can't see (drive.file: not created by it, not picked): not listed, 404 when asked for. */
  hidden: Set<string>;
  /** Simulate someone editing a Doc in the browser. */
  editDoc(id: string, text: string): void;
  byName(name: string): FakeFile | undefined;
  close(): Promise<void>;
}

const read = (req: IncomingMessage) =>
  new Promise<Buffer>((resolve) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
  });

function docJson(f: FakeFile) {
  const content: unknown[] = [{ startIndex: 0, endIndex: 1, sectionBreak: {} }];
  let i = 1;
  for (const line of (f.text! + '\n').split('\n').slice(0, -1)) {
    const run = line + '\n';
    content.push({ startIndex: i, endIndex: i + run.length, paragraph: { elements: [{ startIndex: i, endIndex: i + run.length, textRun: { content: run } }] } });
    i += run.length;
  }
  return { documentId: f.id, revisionId: f.revs!.at(-1)!.id, body: { content } };
}

type Req = { deleteContentRange?: { range: { startIndex: number; endIndex: number } }; insertText?: { location: { index: number }; text: string } };

function apply(text: string, requests: Req[]): string {
  let body = text + '\n';
  for (const r of requests) {
    if (r.deleteContentRange) {
      const { startIndex: s, endIndex: e } = r.deleteContentRange.range;
      if (s < 1 || e > body.length - 1 || e <= s) throw new Error(`Invalid deletion range ${s}-${e}`);
      body = body.slice(0, s - 1) + body.slice(e - 1);
    } else if (r.insertText) {
      const at = r.insertText.location.index;
      if (at < 1 || at > body.length) throw new Error(`Invalid insertion index ${at}`);
      body = body.slice(0, at - 1) + r.insertText.text + body.slice(at - 1);
    }
  }
  return body.slice(0, -1);
}

/** Whether a field selection's parentheses are balanced, as Google requires. */
function balanced(fields: string): boolean {
  let depth = 0;
  for (const c of fields) {
    if (c === '(') depth++;
    else if (c === ')' && --depth < 0) return false;
  }
  return depth === 0;
}

export async function startFakeGoogle(): Promise<FakeGoogle> {
  const files = new Map<string, FakeFile>();
  let seq = 0;
  let revSeq = 0;
  const newId = () => `id${String(++seq).padStart(12, '0')}`;
  const newRev = () => `rev${++revSeq}`;
  const meta = (f: FakeFile) => ({
    id: f.id,
    name: f.name,
    mimeType: f.mimeType,
    parents: f.parents,
    trashed: f.trashed,
    version: String(f.version),
    ...(f.data ? { md5Checksum: createHash('md5').update(f.data).digest('hex'), size: String(f.data.length) } : {}),
  });
  const setDocText = (f: FakeFile, text: string) => {
    f.text = text;
    f.revs!.push({ id: newRev(), text });
    f.version++;
  };

  const fake: FakeGoogle = {
    url: '',
    files,
    maxRevisionAge: 50,
    requests: [],
    tokenRequests: [],
    hidden: new Set(),
    editDoc(id, text) {
      setDocText(files.get(id)!, text);
    },
    byName: (name) => [...files.values()].find((f) => f.name === name && !f.trashed),
    close: () => new Promise((r) => server.close(() => r())),
  };

  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url!, 'http://x');
    const body = await read(req);
    fake.requests.push(`${req.method} ${url.pathname}`);
    const send = (status: number, data: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(data));
    };
    const err = (status: number, message: string) => send(status, { error: { code: status, message } });
    try {
      const path = url.pathname;
      if (path === '/oauth/token') {
        const form = new URLSearchParams(body.toString());
        fake.tokenRequests.push(Object.fromEntries(form));
        if (form.get('grant_type') === 'authorization_code') {
          const code = form.get('code');
          if (code !== 'good-code' && code !== 'no-drive-code') return send(400, { error: 'invalid_grant', error_description: 'Bad code' });
          const claims = Buffer.from(JSON.stringify({ sub: 'u1', email: 'a@example.com', name: 'Ayşe' })).toString('base64url');
          // "no-drive-code": the user unticked Drive access on Google's consent page
          const scope = `openid https://www.googleapis.com/auth/userinfo.email${code === 'good-code' ? ' https://www.googleapis.com/auth/drive.file' : ''}`;
          return send(200, { access_token: 'test-token', expires_in: 3600, refresh_token: code === 'good-code' ? 'refresh-1' : 'refresh-nodrive', id_token: `x.${claims}.y`, scope });
        }
        if (form.get('refresh_token') !== 'refresh-1' && form.get('refresh_token') !== 'r') return send(400, { error: 'invalid_grant' });
        return send(200, { access_token: 'fresh-token', expires_in: 3600 });
      }
      if (path === '/oauth/revoke') {
        fake.tokenRequests.push({ revoked: new URLSearchParams(body.toString()).get('token') ?? '' });
        return send(200, {});
      }
      if (req.headers.authorization !== 'Bearer test-token' && req.headers.authorization !== 'Bearer fresh-token') {
        return err(401, 'Unauthorized');
      }
      // Google refuses a malformed field selection with 400 "Request contains an invalid argument".
      const fields = url.searchParams.get('fields');
      if (fields !== null && !balanced(fields)) return err(400, 'Request contains an invalid argument.');

      // --- Docs
      let m = /^\/docs\/v1\/documents\/([^/:]+)(:batchUpdate)?$/.exec(path);
      if (m) {
        const f = fake.hidden.has(m[1]) ? undefined : files.get(m[1]);
        if (!f || f.mimeType !== DOC_MIME) return err(404, 'Document not found');
        if (!m[2]) return send(200, docJson(f));
        const { requests, writeControl } = JSON.parse(body.toString()) as { requests: Req[]; writeControl?: { targetRevisionId?: string } };
        let next: string;
        try {
          const target = writeControl?.targetRevisionId;
          if (target) {
            const at = f.revs!.findIndex((r) => r.id === target);
            if (at < 0 || f.revs!.length - 1 - at > fake.maxRevisionAge) return err(400, 'The target revision is too old');
            const old = f.revs![at].text;
            next = merge3(old, apply(old, requests), f.text!).text;
          } else next = apply(f.text!, requests);
        } catch (e) {
          return err(400, (e as Error).message);
        }
        if (next !== f.text) setDocText(f, next);
        return send(200, { documentId: f.id, writeControl: { requiredRevisionId: f.revs!.at(-1)!.id } });
      }

      // --- Drive uploads
      if (path === '/upload/drive/v3/files' && req.method === 'POST') {
        const boundary = /boundary=([^;]+)/.exec(String(req.headers['content-type']))![1];
        const raw = body.toString('latin1');
        const parts = raw.split(`--${boundary}`).slice(1, -1);
        const metaPart = parts[0].slice(parts[0].indexOf('\r\n\r\n') + 4, -2);
        const dataPart = parts[1].slice(parts[1].indexOf('\r\n\r\n') + 4, -2);
        const md = JSON.parse(Buffer.from(metaPart, 'latin1').toString('utf8'));
        const f: FakeFile = { id: newId(), name: md.name, mimeType: md.mimeType ?? 'application/octet-stream', parents: md.parents ?? [], trashed: false, version: 1, data: Buffer.from(dataPart, 'latin1') };
        files.set(f.id, f);
        return send(200, meta(f));
      }
      m = /^\/upload\/drive\/v3\/files\/([^/]+)$/.exec(path);
      if (m && req.method === 'PATCH') {
        const f = fake.hidden.has(m[1]) ? undefined : files.get(m[1]);
        if (!f) return err(404, 'File not found');
        f.data = body;
        f.version++;
        return send(200, meta(f));
      }

      // --- Drive
      if (path === '/drive/v3/files' && req.method === 'GET') {
        const q = url.searchParams.get('q') ?? '';
        const parents = [...q.matchAll(/'([^']+)' in parents/g)].map((x) => x[1]);
        const named = /name = '([^']+)'/.exec(q)?.[1];
        const list = [...files.values()].filter(
          (f) => !f.trashed && !fake.hidden.has(f.id) && (named !== undefined ? f.name === named : f.parents.some((p) => parents.includes(p))),
        );
        return send(200, { files: list.map(meta) });
      }
      if (path === '/drive/v3/files' && req.method === 'POST') {
        const md = JSON.parse(body.toString());
        const f: FakeFile = { id: newId(), name: md.name, mimeType: md.mimeType, parents: md.parents ?? ['root'], trashed: false, version: 1 };
        if (f.mimeType === DOC_MIME) {
          f.text = '';
          f.revs = [{ id: newRev(), text: '' }];
        }
        files.set(f.id, f);
        return send(200, meta(f));
      }
      m = /^\/drive\/v3\/files\/([^/]+)$/.exec(path);
      if (m) {
        const f = fake.hidden.has(m[1]) ? undefined : files.get(m[1]);
        if (!f) return err(404, 'File not found');
        if (req.method === 'GET') {
          if (url.searchParams.get('alt') === 'media') {
            if (f.mimeType === DOC_MIME || f.mimeType === FOLDER_MIME) return err(403, 'Use export');
            res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(f.data);
            return;
          }
          if (url.searchParams.get('fields') === 'properties') return send(200, f.properties ? { properties: f.properties } : {});
          return send(200, meta(f));
        }
        if (req.method === 'PATCH') {
          const md = body.length ? JSON.parse(body.toString()) : {};
          if (md.properties) {
            const props = { ...f.properties };
            for (const [k, v] of Object.entries(md.properties as Record<string, string | null>)) {
              if (v === null) delete props[k];
              else if (Buffer.byteLength(k + v) > 124) return err(400, `Property ${k} is too long`);
              else props[k] = v;
            }
            if (Object.keys(props).length > 30) return err(400, 'Too many properties');
            f.properties = props;
          }
          if (md.name) f.name = md.name;
          if (md.trashed) f.trashed = true;
          const add = url.searchParams.get('addParents');
          const remove = url.searchParams.get('removeParents');
          if (add) f.parents = [...f.parents.filter((p) => p !== remove), add];
          f.version++;
          return send(200, meta(f));
        }
      }
      err(404, `No fake for ${req.method} ${path}`);
    } catch (e) {
      err(500, (e as Error).message);
    }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const addr = server.address() as { port: number };
  fake.url = `http://127.0.0.1:${addr.port}`;
  return fake;
}
