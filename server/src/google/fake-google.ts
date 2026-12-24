// A small in-memory stand-in for Google's OAuth and Drive v3 APIs, for tests. Google Docs exist
// only as files from earlier versions of SynTeX, to export and convert.
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { createHash } from 'node:crypto';
import { DOC_MIME, FOLDER_MIME } from './config.ts';

interface FakeFile {
  id: string;
  name: string;
  mimeType: string;
  parents: string[];
  trashed: boolean;
  version: number;
  data?: Buffer;
  /** Docs: their text */
  text?: string;
  /** Public custom properties */
  properties?: Record<string, string>;
  /** Private custom properties, by the Google client that set them: other clients don't see them */
  appProperties?: Record<string, Record<string, string>>;
  /** Someone else's file, shared with this account */
  sharedBy?: string;
}

export interface FakeGoogle {
  url: string;
  files: Map<string, FakeFile>;
  /** Revisions further back than this are refused (like Google's "too old"). */
  maxRevisionAge: number;
  requests: string[];
  tokenRequests: Record<string, string>[];
  /** The Google client whose requests are coming in (co-authors may each use their own) */
  client: string;
  /** Runs once, when a file's new content has arrived but isn't stored yet */
  beforeUpdate?: () => Promise<void>;
  /** Answers to token requests wait for this */
  hold?: Promise<void>;
  /** Simulates another SynTeX (or anyone) uploading new content. */
  upload(id: string, text: string, props?: { properties?: Record<string, string>; appProperties?: Record<string, string> }): void;
  /** A Google Doc, as earlier versions of SynTeX made them. */
  addDoc(name: string, parent: string, text: string): FakeFile;
  byName(name: string): FakeFile | undefined;
  /** A file's content as text, by name */
  text(name: string): string | undefined;
  close(): Promise<void>;
}

const read = (req: IncomingMessage) =>
  new Promise<Buffer>((resolve) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
  });

/** Whether a field selection's parentheses are balanced, as Google requires. */
function balanced(fields: string): boolean {
  let depth = 0;
  for (const c of fields) {
    if (c === '(') depth++;
    else if (c === ')' && --depth < 0) return false;
  }
  return depth === 0;
}

/** Custom properties after a change; null removes one. Refuses what Google refuses. */
function withProps(old: Record<string, string> | undefined, change: Record<string, string | null>): Record<string, string> {
  const props = { ...old };
  for (const [k, v] of Object.entries(change)) {
    if (v === null) delete props[k];
    else if (Buffer.byteLength(k + v) > 124) throw new BadProperties(`Property ${k} is too long`);
    else props[k] = v;
  }
  if (Object.keys(props).length > 30) throw new BadProperties('Too many properties');
  return props;
}
class BadProperties extends Error {}

export async function startFakeGoogle(): Promise<FakeGoogle> {
  const files = new Map<string, FakeFile>();
  let seq = 0;
  const newId = () => `id${String(++seq).padStart(12, '0')}`;
  const meta = (f: FakeFile) => ({
    id: f.id,
    name: f.name,
    mimeType: f.mimeType,
    parents: f.parents,
    trashed: f.trashed,
    version: String(f.version),
    ...(f.data ? { md5Checksum: createHash('md5').update(f.data).digest('hex'), size: String(f.data.length) } : {}),
    ...(f.properties ? { properties: f.properties } : {}),
    ...(f.appProperties?.[fake.client] ? { appProperties: f.appProperties[fake.client] } : {}),
    ownedByMe: !f.sharedBy,
    owners: [{ displayName: f.sharedBy ?? 'Ayşe' }],
  });

  const fake: FakeGoogle = {
    url: '',
    files,
    maxRevisionAge: 50,
    requests: [],
    tokenRequests: [],
    client: 'syntex',
    upload(id, text, props) {
      const f = files.get(id)!;
      f.data = Buffer.from(text, 'utf8');
      if (props?.properties) f.properties = withProps(f.properties, props.properties);
      if (props?.appProperties) f.appProperties = { ...f.appProperties, [fake.client]: withProps(f.appProperties?.[fake.client], props.appProperties) };
      f.version++;
    },
    addDoc(name, parent, text) {
      const f: FakeFile = { id: newId(), name, mimeType: DOC_MIME, parents: [parent], trashed: false, version: 1, text };
      files.set(f.id, f);
      return f;
    },
    byName: (name) => [...files.values()].find((f) => f.name === name && !f.trashed),
    text: (name) => fake.byName(name)?.data?.toString('utf8'),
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
        await fake.hold;
        if (form.get('grant_type') === 'authorization_code') {
          const code = form.get('code');
          if (code !== 'good-code' && code !== 'no-drive-code') return send(400, { error: 'invalid_grant', error_description: 'Bad code' });
          const claims = Buffer.from(JSON.stringify({ sub: 'u1', email: 'a@example.com', name: 'Ayşe' })).toString('base64url');
          // "no-drive-code": the user unticked Drive access on Google's consent page
          const scope = `openid https://www.googleapis.com/auth/userinfo.email${code === 'good-code' ? ' https://www.googleapis.com/auth/drive' : ''}`;
          return send(200, { access_token: 'test-token', expires_in: 3600, refresh_token: code === 'good-code' ? 'refresh-1' : 'refresh-nodrive', id_token: `x.${claims}.y`, scope });
        }
        if (form.get('refresh_token') === 'other-client') return send(401, { error: 'unauthorized_client', error_description: 'Unauthorized' });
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

      // --- Drive uploads
      if (path === '/upload/drive/v3/files' && req.method === 'POST') {
        const boundary = /boundary=([^;]+)/.exec(String(req.headers['content-type']))![1];
        const raw = body.toString('latin1');
        const parts = raw.split(`--${boundary}`).slice(1, -1);
        const metaPart = parts[0].slice(parts[0].indexOf('\r\n\r\n') + 4, -2);
        const dataPart = parts[1].slice(parts[1].indexOf('\r\n\r\n') + 4, -2);
        const md = JSON.parse(Buffer.from(metaPart, 'latin1').toString('utf8'));
        const f: FakeFile = {
          id: newId(),
          name: md.name,
          mimeType: md.mimeType ?? 'application/octet-stream',
          parents: md.parents ?? [],
          trashed: false,
          version: 1,
          data: Buffer.from(dataPart, 'latin1'),
          ...(md.properties ? { properties: withProps(undefined, md.properties) } : {}),
          ...(md.appProperties ? { appProperties: { [fake.client]: withProps(undefined, md.appProperties) } } : {}),
        };
        files.set(f.id, f);
        return send(200, meta(f));
      }
      let m = /^\/upload\/drive\/v3\/files\/([^/]+)$/.exec(path);
      if (m && req.method === 'PATCH') {
        const f = files.get(m[1]);
        if (!f) return err(404, 'File not found');
        const { client, beforeUpdate } = fake;
        fake.beforeUpdate = undefined;
        await beforeUpdate?.();
        if (url.searchParams.get('uploadType') === 'multipart') {
          const boundary = /boundary=([^;]+)/.exec(String(req.headers['content-type']))![1];
          const parts = body.toString('latin1').split(`--${boundary}`).slice(1, -1);
          const md = JSON.parse(Buffer.from(parts[0].slice(parts[0].indexOf('\r\n\r\n') + 4, -2), 'latin1').toString('utf8'));
          f.data = Buffer.from(parts[1].slice(parts[1].indexOf('\r\n\r\n') + 4, -2), 'latin1');
          if (md.properties) f.properties = withProps(f.properties, md.properties);
          if (md.appProperties) f.appProperties = { ...f.appProperties, [client]: withProps(f.appProperties?.[client], md.appProperties) };
        } else f.data = body;
        f.version++;
        return send(200, meta(f));
      }

      // --- Drive
      if (path === '/drive/v3/files' && req.method === 'GET') {
        // Enough of Drive's query language for SynTeX's queries; every condition must hold.
        const q = url.searchParams.get('q') ?? '';
        const parents = [...q.matchAll(/'([^']+)' in parents/g)].map((x) => x[1]);
        const named = /name = '([^']+)'/.exec(q)?.[1];
        const mime = /mimeType = '([^']+)'/.exec(q)?.[1];
        const shared = /\bsharedWithMe\b/.test(q);
        const list = [...files.values()].filter(
          (f) =>
            !f.trashed &&
            (!parents.length || f.parents.some((p) => parents.includes(p))) &&
            (named === undefined || f.name === named) &&
            (mime === undefined || f.mimeType === mime) &&
            (!shared || !!f.sharedBy),
        );
        if (url.searchParams.get('orderBy') === 'name') list.sort((a, b) => a.name.localeCompare(b.name));
        return send(200, { files: list.map(meta) });
      }
      if (path === '/drive/v3/files' && req.method === 'POST') {
        const md = JSON.parse(body.toString());
        const f: FakeFile = { id: newId(), name: md.name, mimeType: md.mimeType, parents: md.parents ?? ['root'], trashed: false, version: 1 };
        files.set(f.id, f);
        return send(200, meta(f));
      }
      m = /^\/drive\/v3\/files\/([^/]+)\/export$/.exec(path);
      if (m) {
        const f = files.get(m[1]);
        if (!f || f.mimeType !== DOC_MIME) return err(404, 'File not found');
        // Like Google: a byte order mark and Windows line ends.
        res.writeHead(200, { 'content-type': 'text/plain' }).end('\ufeff' + f.text!.replace(/\n/g, '\r\n'));
        return;
      }
      m = /^\/drive\/v3\/files\/([^/]+)$/.exec(path);
      if (m) {
        const f = files.get(m[1]);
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
          if (md.properties) f.properties = withProps(f.properties, md.properties);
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
