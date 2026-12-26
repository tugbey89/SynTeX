import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { diffWords } from '../../../shared/diff.ts';
import { compareLatex } from './features.ts';

test('word diff: unchanged parts are kept, changed words are marked', () => {
  const ops = diffWords('The sample were annealed at 300 K.', 'The samples were annealed at 300 K.');
  assert.deepEqual(ops, [
    { op: 'eq', text: 'The ' },
    { op: 'del', text: 'sample' },
    { op: 'ins', text: 'samples' },
    { op: 'eq', text: ' were annealed at 300 K.' },
  ]);
  const joined = (o: typeof ops, skip: string) => o.filter((x) => x.op !== skip).map((x) => x.text).join('');
  const a = 'MoS$_2$ shows strong PL~\\cite{mak2010}.\nSecond line.';
  const b = 'Monolayer MoS$_2$ exhibits strong photoluminescence~\\cite{mak2010}.\nSecond line here.';
  const d = diffWords(a, b);
  assert.equal(joined(d, 'ins'), a);
  assert.equal(joined(d, 'del'), b);
});

test('LaTeX comparison: lost citations, labels and math are flagged', () => {
  const before = 'As shown in Fig.~\\ref{fig:pl}, $E_A$ shifts~\\cite{a,b}.\\label{eq:x}';
  assert.deepEqual(compareLatex(before, before), []);
  const w = compareLatex(before, 'As shown in Fig.~\\ref{fig:pl}, the energy shifts~\\cite{a,c}.');
  assert.ok(w.some((x) => x.includes('Lost citations: b')));
  assert.ok(w.some((x) => x.includes('Added citations: c')));
  assert.ok(w.some((x) => x.includes('Lost labels: eq:x')));
  assert.ok(w.some((x) => x.includes('$E_A$')));
});

test('word diff: changes separated only by spaces merge into one block', () => {
  const ops = diffWords('Bu calismada sonuc onemli.', 'In this work the result is important.');
  assert.deepEqual(ops.map((o) => o.op), ['del', 'ins', 'eq']);
  assert.equal(ops[0].text, 'Bu calismada sonuc onemli');
  assert.equal(ops[1].text, 'In this work the result is important');
});

test('model seçimi: işleme göre model, Haiku\'da yedek model yok, geçersiz model reddedilir', async () => {
  // Never touch the user's real settings file
  process.env.SYNTEX_SETTINGS = join(mkdtempSync(join(tmpdir(), 'syntex-')), 'settings.json');
  const { getModels, setModels, requestParams, DEFAULT_MODEL } = await import('./client.ts');
  assert.deepEqual(await getModels(), { fix: DEFAULT_MODEL, rewrite: DEFAULT_MODEL, review: DEFAULT_MODEL });
  await setModels({ rewrite: 'claude-haiku-5-5', review: 'claude-fable-5-2' });
  const rw = await requestParams('rewrite');
  assert.equal(rw.model, 'claude-haiku-5-5');
  assert.deepEqual(rw.fallback, {});
  const rv = await requestParams('review');
  assert.equal(rv.effort, 'high');
  assert.equal((rv.fallback as { fallbacks?: string }).fallbacks, 'default');
  const fx = await requestParams('fix');
  assert.equal(fx.model, DEFAULT_MODEL);
  assert.equal(fx.effort, 'medium');
  await assert.rejects(setModels({ fix: 'gpt-4' }), /Unknown model/);
  await setModels({ fix: 'gpt-6-luna' });
  assert.equal((await requestParams('fix')).provider, 'openai');
  assert.deepEqual((await requestParams('fix')).fallback, {});
  await assert.rejects(setModels({ other: 'claude-opus-5-5' } as Record<string, string>), /Unknown AI task/);
});

test('OpenAI and Gemini: request shape, streamed text, JSON answers and errors', async (t) => {
  process.env.SYNTEX_SETTINGS = join(mkdtempSync(join(tmpdir(), 'syntex-')), 'settings.json');
  const { createServer } = await import('node:http');
  const { z } = await import('zod');
  const { setModels, setApiKey } = await import('./client.ts');
  const { endpoints, generateJson, streamText, jsonSchema } = await import('./llm.ts');

  const seen: { url: string; headers: Record<string, unknown>; body: any }[] = [];
  let reply: (url: string) => { status?: number; sse?: unknown[]; json?: unknown } = () => ({ sse: [] });
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      seen.push({ url: req.url!, headers: req.headers, body: JSON.parse(raw) });
      const r = reply(req.url!);
      if (r.json) {
        res.writeHead(r.status ?? 400, { 'content-type': 'application/json' }).end(JSON.stringify(r.json));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      // Split events across chunks to exercise the SSE parser
      const text = r.sse!.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('');
      res.write(text.slice(0, 7));
      res.end(text.slice(7));
    });
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  endpoints.openai = `${base}/openai`;
  endpoints.gemini = `${base}/gemini`;

  await assert.rejects(setApiKey('openai', 'sk-ant-api03-xxxxxxxxxxxxxxxxxxxxxxxx'), /OpenAI API key/);
  await setApiKey('openai', 'sk-proj-abcdefghijklmnopqrstuvwxyz');
  await setApiKey('gemini', 'AIzaSyabcdefghijklmnopqrstuvwxyz0123456');
  const Schema = z.object({ explanation: z.string(), n: z.number().int() });

  // OpenAI: Responses API, strict JSON schema, reasoning effort from the task
  await setModels({ fix: 'gpt-6.2-sol', rewrite: 'gemini-4-hydrogen', review: 'gemini-4-carbon' });
  reply = () => ({
    sse: [
      { type: 'response.created' },
      { type: 'response.output_text.delta', delta: '{"explanation":"ok",' },
      { type: 'response.output_text.delta', delta: '"n":3}' },
      { type: 'response.completed' },
    ],
  });
  assert.deepEqual(await generateJson('fix', { system: 'S', user: 'U' }, Schema), { explanation: 'ok', n: 3 });
  const o = seen.at(-1)!;
  assert.equal(o.url, '/openai/responses');
  assert.equal(o.headers.authorization, 'Bearer sk-proj-abcdefghijklmnopqrstuvwxyz');
  assert.equal(o.body.model, 'gpt-6.2-sol');
  assert.equal(o.body.instructions, 'S');
  assert.deepEqual(o.body.reasoning, { effort: 'medium' });
  assert.equal(o.body.text.format.type, 'json_schema');
  assert.equal(o.body.text.format.strict, true);
  assert.equal(o.body.text.format.schema.additionalProperties, false);
  assert.equal(o.body.text.format.schema.$schema, undefined);
  assert.equal(o.body.text.format.schema.properties.n.maximum, undefined);

  reply = () => ({ sse: [{ type: 'response.incomplete', response: { incomplete_details: { reason: 'max_output_tokens' } } }] });
  await assert.rejects(generateJson('fix', { system: 'S', user: 'U' }, Schema), /length limit/);
  reply = () => ({ status: 401, json: { error: { message: 'Incorrect API key provided' } } });
  await assert.rejects(generateJson('fix', { system: 'S', user: 'U' }, Schema), /Invalid API key for the OpenAI API/);

  // Gemini: streamed text, thought parts skipped, key in header
  reply = () => ({
    sse: [
      { candidates: [{ content: { parts: [{ text: 'thinking', thought: true }] } }] },
      { candidates: [{ content: { parts: [{ text: 'Hello ' }] } }] },
      { candidates: [{ content: { parts: [{ text: 'world' }] }, finishReason: 'STOP' }] },
    ],
  });
  let out = '';
  for await (const d of streamText('rewrite', { system: 'S', user: 'U' })) out += d;
  assert.equal(out, 'Hello world');
  const g = seen.at(-1)!;
  assert.equal(g.url, '/gemini/models/gemini-4-hydrogen:streamGenerateContent?alt=sse');
  assert.equal(g.headers['x-goog-api-key'], 'AIzaSyabcdefghijklmnopqrstuvwxyz0123456');
  assert.deepEqual(g.body.systemInstruction, { parts: [{ text: 'S' }] });
  assert.equal(g.body.generationConfig.responseMimeType, undefined);

  // Gemini JSON: schema without additionalProperties; wrong shape is rejected
  reply = () => ({ sse: [{ candidates: [{ content: { parts: [{ text: '{"explanation":"x","n":"no"}' }] }, finishReason: 'STOP' }] }] });
  await assert.rejects(generateJson('review', { system: 'S', user: 'U' }, Schema), /wrong shape/);
  assert.equal(seen.at(-1)!.body.generationConfig.responseMimeType, 'application/json');
  assert.equal(seen.at(-1)!.body.generationConfig.responseJsonSchema.additionalProperties, undefined);
  reply = () => ({ sse: [{ promptFeedback: { blockReason: 'SAFETY' } }] });
  await assert.rejects(generateJson('review', { system: 'S', user: 'U' }, Schema), /declined/);
  reply = () => ({ status: 400, json: [{ error: { message: 'API key not valid. Please pass a valid API key.' } }] });
  await assert.rejects(generateJson('review', { system: 'S', user: 'U' }, Schema), /Invalid API key for the Gemini API/);

  // Not connected: a clear message naming the provider
  await setApiKey('gemini', null);
  delete process.env.GEMINI_API_KEY;
  delete process.env.GOOGLE_API_KEY;
  await assert.rejects(generateJson('review', { system: 'S', user: 'U' }, Schema), /Gemini API not connected/);
  assert.equal(jsonSchema(Schema, 'gemini').$schema, undefined);
});

test('API keys: Gemini formats other than AIza…, copied whitespace, and a check with the provider', async (t) => {
  const { normalizeApiKey } = await import('./client.ts');
  const { checkApiKey, endpoints } = await import('./llm.ts');
  assert.equal(normalizeApiKey('gemini', 'AQ.Ab8RN6Lx-abc_def.ghi123456789'), 'AQ.Ab8RN6Lx-abc_def.ghi123456789');
  assert.equal(normalizeApiKey('gemini', '  AIzaSyabcdefghij\nklmnopqrstuvwxyz0123456 '), 'AIzaSyabcdefghijklmnopqrstuvwxyz0123456');
  assert.throws(() => normalizeApiKey('gemini', 'short'), /Gemini API key/);
  assert.throws(() => normalizeApiKey('anthropic', 'AIzaSyabcdefghijklmnopqrstuvwxyz0123456'), /sk-ant-/);

  const { createServer } = await import('node:http');
  const seen: { url?: string; key?: string }[] = [];
  const server = createServer((req, res) => {
    seen.push({ url: req.url, key: String(req.headers['x-goog-api-key'] ?? req.headers.authorization ?? '') });
    const good = /good/.test(String(req.headers['x-goog-api-key'] ?? req.headers.authorization));
    res.writeHead(good ? 200 : 400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(good ? { models: [] } : { error: { message: 'API key not valid. Please pass a valid API key.' } }));
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const saved = { ...endpoints };
  t.after(() => Object.assign(endpoints, saved));
  endpoints.gemini = `${base}/gemini`;
  endpoints.openai = `${base}/openai`;

  await checkApiKey('gemini', 'AQ.good-key-0123456789');
  assert.deepEqual(seen[0], { url: '/gemini/models?pageSize=1', key: 'AQ.good-key-0123456789' });
  await assert.rejects(checkApiKey('gemini', 'AQ.bad-key-0123456789'), /Gemini API didn't accept this key: API key not valid/);
  await assert.rejects(checkApiKey('openai', 'sk-bad-0123456789012345678'), /didn't accept this key/);
  assert.equal(seen[2].key, 'Bearer sk-bad-0123456789012345678');

  // Offline: saved without the check
  endpoints.gemini = 'http://127.0.0.1:1';
  await checkApiKey('gemini', 'AQ.any-key-0123456789');
});

test('AI options: API model or agent per option', async () => {
  process.env.SYNTEX_SETTINGS = join(mkdtempSync(join(tmpdir(), 'syntex-')), 'settings.json');
  const { getRoutes, setRoute, setModels, validRoute } = await import('./client.ts');
  await setModels({ rewrite: 'claude-haiku-5-5', fix: 'claude-sonnet-5-5' });
  const routes = await getRoutes();
  assert.deepEqual(routes.polish, { via: 'api', model: 'claude-haiku-5-5' }, 'without a choice, the task model');
  assert.deepEqual(routes.fix, { via: 'api', model: 'claude-sonnet-5-5' });
  await setRoute('grammar', { via: 'agent', agent: 'agy', model: 'gemini-4-hydrogen', effort: 'medium' });
  await setRoute('polish', { via: 'api', model: 'claude-opus-5-5' });
  const after = await getRoutes();
  assert.deepEqual(after.grammar, { via: 'agent', agent: 'agy', model: 'gemini-4-hydrogen', effort: 'medium' });
  assert.deepEqual(after.polish, { via: 'api', model: 'claude-opus-5-5' });
  assert.deepEqual(after.shorten, { via: 'api', model: 'claude-haiku-5-5' }, 'other options keep the task model');
  // Refused: unknown option, model, agent, a model name that could be a command, an effort the agent lacks
  await assert.rejects(setRoute('other', { via: 'api', model: 'claude-opus-5-5' }), /Unknown AI option/);
  await assert.rejects(setRoute('fix', { via: 'api', model: 'gpt-4' }), /Unknown model/);
  await assert.rejects(setRoute('fix', { via: 'agent', agent: 'rm' }), /Unknown model, agent/);
  await assert.rejects(setRoute('fix', { via: 'agent', agent: 'claude', model: 'opus; rm -rf ~' }), /Unknown model, agent/);
  assert.deepEqual(validRoute({ via: 'agent', agent: 'gemini', effort: 'high' }), { via: 'agent', agent: 'gemini' }, 'Gemini CLI takes no effort');
});

// A stand-in "claude" that records how it was run: a shell script on Linux and macOS, a small
// program on Windows (built with PowerShell's Add-Type), so the prompt goes through the same
// command line a real agent's does.
function fakeClaude(bin: string): (mode: 'echo' | 'json' | 'fail' | 'limit') => void {
  const setMode = (mode: string) => writeFileSync(join(bin, 'mode.txt'), mode);
  if (process.platform === 'win32') {
    const src = join(bin, 'claude.cs');
    writeFileSync(
      src,
      `using System; using System.IO;
public static class FakeClaude {
  public static int Main(string[] a) {
    string dir = AppDomain.CurrentDomain.BaseDirectory;
    string mode = File.ReadAllText(Path.Combine(dir, "mode.txt")).Trim();
    if (mode == "fail") { Console.Error.WriteLine("Error: not logged in"); return 1; }
    if (mode == "limit") { Console.WriteLine("You've hit your limit"); return 1; }
    if (mode == "json") { Console.WriteLine("Here it is:"); Console.WriteLine("\`\`\`json"); Console.WriteLine("{\\"explanation\\":\\"ok\\",\\"n\\":2}"); Console.WriteLine("\`\`\`"); return 0; }
    File.WriteAllText(Path.Combine(dir, "args.txt"), string.Join("\\u0000", a));
    Console.Write("cwd=" + Environment.CurrentDirectory + " model=" + Environment.GetEnvironmentVariable("SYNTEX_AGENT_MODEL") + " items=" + Directory.GetFileSystemEntries(".").Length + " ");
    return 0;
  }
}`,
    );
    const exe = join(bin, 'claude.exe');
    const r = spawnSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', `Add-Type -TypeDefinition (Get-Content -Raw -LiteralPath '${src}') -OutputAssembly '${exe}' -OutputType ConsoleApplication`],
      { encoding: 'utf8' },
    );
    assert.equal(r.status, 0, `building the stand-in agent: ${r.stderr}`);
    // Found by "where" on the PATH, like an installed agent; PowerShell runs it from there
    process.env.PATH = `${bin};${process.env.PATH}`;
  } else {
    const script = join(bin, 'claude');
    writeFileSync(
      script,
      `#!/bin/sh
dir=$(dirname "$0")
case $(cat "$dir/mode.txt") in
  fail) echo 'Error: not logged in' >&2; exit 1 ;;
  limit) echo "You've hit your limit"; exit 1 ;;
  json) echo 'Here it is:'; echo '\`\`\`json'; echo '{"explanation":"ok","n":2}'; echo '\`\`\`'; exit 0 ;;
esac
for a in "$@"; do printf '%s\\000' "$a"; done > "$dir/args.txt"
printf 'cwd=%s model=%s items=%s ' "$PWD" "$SYNTEX_AGENT_MODEL" "$(ls -A | wc -l | tr -d ' ')"
`,
    );
    chmodSync(script, 0o755);
    // A stand-in login shell whose PATH has only the stand-in agent and the system tools, so a real
    // agent installed on this computer can never run (a real login shell would reset the PATH)
    const shell = join(bin, 'fake-shell');
    writeFileSync(shell, `#!/bin/sh\nshift; shift\nPATH='${bin}:/usr/bin:/bin' exec /bin/sh -c "$1"\n`);
    chmodSync(shell, 0o755);
    process.env.SYNTEX_SHELL = shell;
  }
  return setMode;
}

test('AI options through an agent: answer streamed, runs in an empty folder, errors explained', async () => {
  process.env.SYNTEX_SETTINGS = join(mkdtempSync(join(tmpdir(), 'syntex-')), 'settings.json');
  const { z } = await import('zod');
  const bin = mkdtempSync(join(tmpdir(), 'syntex-bin-'));
  const mode = fakeClaude(bin);
  const { setRoute } = await import('./client.ts');
  const { streamText, generateJson } = await import('./llm.ts');
  const { agentMessage } = await import('./agentRun.ts');
  await setRoute('polish', { via: 'agent', agent: 'claude', model: 'haiku' });

  // Quotes, backslashes, a trailing backslash and new lines must reach the agent unchanged
  const prompt = { system: 'SYS with "quotes" and C:\\path\\', user: 'USER: say "hi"\n\\"escaped\\" and a trailing backslash \\' };
  mode('echo');
  // Windows: Windows PowerShell 5.1 (the default) and PowerShell 7 (pwsh), when installed
  const win = process.platform === 'win32';
  const shells = win ? ['powershell.exe', ...(spawnSync('where', ['pwsh.exe']).status === 0 ? ['pwsh.exe'] : [])] : [process.env.SYNTEX_SHELL];
  for (const shell of shells) {
    if (win) process.env.SYNTEX_SHELL = shell;
    let out = '';
    for await (const d of streamText('rewrite', prompt, 'polish')) out += d;
    const m = /cwd=(.+) model=(\S+) items=(\d+) $/.exec(out);
    assert.ok(m, `the agent ran (${shell}): ${out}`);
    assert.match(m[1], /[/\\]syntex-ai-[^/\\]+$/, 'in a temporary folder');
    assert.equal(realpathSync.native(dirname(m[1])), realpathSync.native(tmpdir()), 'in the temporary folder');
    assert.equal(m[2], 'haiku', 'the chosen model');
    assert.equal(m[3], '0', 'an empty folder');
    const args = readFileSync(join(bin, 'args.txt'), 'utf8').split('\0');
    if (!win) args.pop(); // the shell script ends every argument with NUL
    const expected = ['--model', 'haiku', '--tools', 'Read', '--strict-mcp-config', '--output-format', 'text', '--no-session-persistence', '-p', agentMessage(prompt, 'the revised passage')];
    assert.deepEqual(args, expected, `the whole prompt as one argument, unchanged (${shell})`);
  }

  mode('json');
  await setRoute('fix', { via: 'agent', agent: 'claude' });
  const json = await generateJson('fix', { system: 's', user: 'u' }, z.object({ explanation: z.string(), n: z.number() }));
  assert.deepEqual(json, { explanation: 'ok', n: 2 });

  mode('fail');
  await assert.rejects(
    (async () => {
      for await (const _ of streamText('rewrite', { system: 's', user: 'u' }, 'polish'));
    })(),
    /Claude Code stopped with an error \(exit code 1\):\nError: not logged in\nSign in to Claude Code/,
  );
  // A reason given as the answer isn't lost
  mode('limit');
  await assert.rejects(generateJson('fix', { system: 's', user: 'u' }, z.object({ n: z.number() })), /exit code 1\):\nYou've hit your limit$/);
});
