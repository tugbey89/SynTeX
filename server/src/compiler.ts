import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { mkdir, readFile, stat } from 'node:fs/promises';
import path, { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { ROOT, buildOutput } from './paths.ts';

export type Severity = 'error' | 'warning';

export interface Diagnostic {
  file: string | null;
  line: number | null;
  severity: Severity;
  message: string;
}

export interface CompileResult {
  ok: boolean;
  durationMs: number;
  pdf: boolean;
  diagnostics: Diagnostic[];
  output: string;
}

const EXE = process.platform === 'win32' ? 'tectonic.exe' : 'tectonic';

const isPathLike = (c: string) => isAbsolute(c) || c.includes('/') || c.includes(sep);

/**
 * The Tectonic found last, with its version: running it to check blocks the server (and costs
 * more on Windows), so it's done again only when TECTONIC changes or the file is gone. Not finding
 * it isn't remembered, so a Tectonic installed while SynTeX runs is picked up.
 */
let found: { env: string | undefined; bin: string; version: string } | null = null;

/** Looks for Tectonic in order: the TECTONIC environment variable, ./bin/tectonic(.exe), PATH. */
export function findTectonic(): string | null {
  if (found && found.env === process.env.TECTONIC && (!isPathLike(found.bin) || existsSync(found.bin))) return found.bin;
  found = null;
  const candidates = [process.env.TECTONIC, resolve(ROOT, 'bin', EXE), 'tectonic'];
  for (const c of candidates) {
    if (!c) continue;
    if (isPathLike(c) && !existsSync(c)) continue;
    const r = spawnSync(c, ['--version'], { encoding: 'utf8' });
    if (r.status === 0) {
      found = { env: process.env.TECTONIC, bin: c, version: (r.stdout ?? '').trim() };
      return c;
    }
  }
  return null;
}

export function tectonicVersion(bin: string): string {
  if (found?.bin === bin) return found.version;
  return (spawnSync(bin, ['--version'], { encoding: 'utf8' }).stdout ?? '').trim();
}

/**
 * A compile that prints nothing for this long is stopped: TeX caught in an endless loop
 * (\def\a{\a}\a) would otherwise run forever and hold up every later compile of the project.
 * Tectonic prints while it downloads packages and between TeX passes, so a slow first compile
 * isn't cut short.
 */
const IDLE_LIMIT_MS = Number(process.env.SYNTEX_COMPILE_IDLE_MS) || 120_000;
/** Longest compile, however much it prints. */
const TIME_LIMIT_MS = Number(process.env.SYNTEX_COMPILE_TIME_MS) || 20 * 60_000;
/** Output kept from one compile; a loop printing \message endlessly is stopped there. */
const MAX_OUTPUT = 8 * 1024 * 1024;

/** Compiles running now, stopped when SynTeX quits so no Tectonic is left behind using the CPU. */
const running = new Set<ChildProcess>();
export function stopCompiles() {
  for (const child of running) child.kill();
  running.clear();
}
process.once('exit', stopCompiles);

// Queues compiles per project; two compiles never run at once.
const queues = new Map<string, Promise<unknown>>();

export function compile(projectPath: string, mainFile: string): Promise<CompileResult> {
  const prev = queues.get(projectPath) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(() => runTectonic(projectPath, mainFile));
  queues.set(projectPath, next);
  // Forget the project once its last compile is done.
  void next.catch(() => {}).then(() => {
    if (queues.get(projectPath) === next) queues.delete(projectPath);
  });
  return next;
}

/** Resolves once the project's queued compiles are done (their output files are complete). */
export async function whenCompiled(projectPath: string): Promise<void> {
  await queues.get(projectPath)?.catch(() => {});
}

async function runTectonic(projectPath: string, mainFile: string): Promise<CompileResult> {
  const bin = findTectonic();
  if (!bin) {
    return {
      ok: false,
      durationMs: 0,
      pdf: false,
      output: '',
      diagnostics: [
        {
          file: null,
          line: null,
          severity: 'error',
          message:
            'Tectonic not found. See README.md for installation (bin/tectonic or PATH).',
        },
      ],
    };
  }

  const out = (ext: string) => buildOutput(projectPath, mainFile, ext);
  const pdfPath = out('.pdf');
  const logPath = out('.log');
  const blgPath = out('.blg');
  const prevPdfMtime = await stat(pdfPath).then((s) => s.mtimeMs, () => -1);
  const outDir = dirname(pdfPath);
  await mkdir(outDir, { recursive: true });
  const started = Date.now();

  const args = ['--outdir', outDir, '--synctex', '--keep-logs', '--keep-intermediates', '--', mainFile];
  let stopped: string | null = null;
  const output = await new Promise<{ code: number | null; text: string }>((res) => {
    const child = spawn(bin, args, { cwd: projectPath, stdio: ['ignore', 'pipe', 'pipe'] });
    running.add(child);
    let text = '';
    let killTimer: ReturnType<typeof setTimeout> | null = null;
    const stop = (why: string) => {
      if (stopped) return;
      stopped = why;
      child.kill();
      killTimer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          /* already exited */
        }
      }, 5000);
      killTimer.unref();
    };
    let idle = setTimeout(() => stop(`Tectonic printed nothing for ${Math.round(IDLE_LIMIT_MS / 1000)} seconds`), IDLE_LIMIT_MS);
    const limit = setTimeout(() => stop(`the compile took longer than ${Math.round(TIME_LIMIT_MS / 60_000)} minutes`), TIME_LIMIT_MS);
    // Decoded as a stream: a letter such as "ş" may be split between two pieces of output.
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    const onData = (d: string) => {
      clearTimeout(idle);
      idle = setTimeout(() => stop(`Tectonic printed nothing for ${Math.round(IDLE_LIMIT_MS / 1000)} seconds`), IDLE_LIMIT_MS);
      if (text.length < MAX_OUTPUT) text += d;
      else stop('Tectonic printed more than 8 MB of messages');
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    const done = (code: number | null, out: string) => {
      clearTimeout(idle);
      clearTimeout(limit);
      if (killTimer) clearTimeout(killTimer);
      running.delete(child);
      // Windows builds of Tectonic end lines with \r\n.
      res({ code, text: out.replace(/\r\n/g, '\n') });
    };
    child.on('close', (code) => done(code, text));
    child.on('error', (err) => done(-1, String(err)));
  });

  const pdfStat = await stat(pdfPath).catch(() => null);
  const pdfExists =
    pdfStat !== null &&
    (prevPdfMtime < 0 ? pdfStat.mtimeMs >= started - 1000 : pdfStat.mtimeMs > prevPdfMtime || (output.code === 0 && !stopped && pdfStat.mtimeMs >= started - 1000));

  const diagnostics = parseTectonicOutput(output.text);
  if (stopped) {
    diagnostics.unshift({
      file: null,
      line: null,
      severity: 'error',
      message: `Compilation stopped: ${stopped}. A macro that calls itself without end (an endless loop) is the usual cause; the last change made is the place to look.`,
    });
  }
  if (output.code !== 0 && !diagnostics.some((d) => d.severity === 'error')) {
    // If Tectonic didn't print the error, look at the TeX log file.
    const log = await readFile(logPath, 'utf8').then((s) => s.replace(/\r\n/g, '\n'), () => '');
    diagnostics.push(...parseTexLog(log, mainFile));
  }
  // BibTeX's own messages (repeated entries, syntax errors, missing entries) are in the .blg
  // file; Tectonic only says that BibTeX had errors.
  const blgStat = await stat(blgPath).catch(() => null);
  if (blgStat && blgStat.mtimeMs >= started - 1000) {
    const blgText = await readFile(blgPath, 'utf8').then((s) => s.replace(/\r\n/g, '\n'), () => '');
    const bib = blgText ? parseBibtexLog(blgText) : [];
    if (bib.length) {
      const summary = diagnostics.findIndex((d) => !d.file && /(errors|warnings) were issued by BibTeX/.test(d.message));
      if (summary >= 0) diagnostics.splice(summary, 1, ...bib);
      else diagnostics.push(...bib);
    }
  }
  for (const d of diagnostics) if (d.file) d.file = resolveSourceFile(projectPath, mainFile, projectRelative(projectPath, d.file));

  return {
    ok: output.code === 0 && !stopped,
    durationMs: Date.now() - started,
    pdf: pdfExists,
    diagnostics: dedupe(diagnostics),
    output: output.text,
  };
}

/**
 * Turns a file name from compiler output into a project-relative "/" path, so the editor can
 * open it: "./sections\\intro.tex" → "sections/intro.tex", and absolute paths inside the
 * project (as Windows builds may print them) lose the project prefix.
 */
export function projectRelative(projectPath: string, file: string, p: typeof path = path): string {
  let f = file.replace(/\\/g, '/').replace(/^\.\//, '');
  if (p.isAbsolute(file)) {
    const roots = [projectPath];
    if (p === path) {
      try {
        const real = realpathSync(projectPath);
        if (real !== projectPath) roots.push(real);
      } catch {
        /* ignore */
      }
    }
    for (const root of roots) {
      const rel = p.relative(root, file).split(p.sep).join('/');
      if (!rel.startsWith('..') && !p.isAbsolute(rel)) {
        f = rel;
        break;
      }
    }
  }
  return f;
}

/**
 * TeX looks files up next to the main file, so with "chapters/main.tex" Tectonic reports
 * "main.tex" and "sec/intro" for chapters/main.tex and chapters/sec/intro.tex. Returns the
 * project path of the file that exists, preferring the main file's folder.
 */
export function resolveSourceFile(projectPath: string, mainFile: string, file: string): string {
  const base = path.posix.dirname(mainFile.replace(/\\/g, '/'));
  const candidates = [base === '.' ? file : path.posix.join(base, file), file];
  for (const c of candidates) {
    if (existsSync(join(projectPath, c))) return c;
    if (!/\.[a-z]+$/i.test(c) && existsSync(join(projectPath, `${c}.tex`))) return `${c}.tex`;
  }
  return file;
}

/**
 * Parses lines like "error: main.tex:12: Undefined control sequence". Tectonic may print the
 * location alone ("warning: main.tex:4: ") with the message on the next line, which may or may
 * not start with "warning:"; that line becomes the located diagnostic's message.
 */
export function parseTectonicOutput(text: string): Diagnostic[] {
  const out: Diagnostic[] = [];
  // The last diagnostic is a bare location: the next line is its message
  let needsMessage = false;
  // The last diagnostic can take indented continuation lines
  let open = false;
  for (const raw of text.split('\n')) {
    const line = raw.trimEnd();
    const m = /^\s*(error|warning):(\s+)(?:(.+?):(\d+):\s*)?(.*)$/.exec(line);
    if (!m) {
      // "warning: main.tex:4: " followed by the TeX message on its own line
      const last = out[out.length - 1];
      if (needsMessage && last && line.trim()) last.message = line.trim().replace(/!$/, '');
      open = needsMessage = false;
      continue;
    }
    const [, sev, gap, file, ln, msg] = m;
    // Tectonic summary lines such as "halted on potentially-recoverable error"
    if (/^(the (Xe)?TeX engine had an|halted on|something bad happened inside)/i.test(msg)) continue;
    const last = out[out.length - 1];
    const sameKind = !!last && last.severity === sev && !file;
    // Multi-line warnings continue on indented "warning:   …" lines; join them into one message.
    if (sameKind && (needsMessage || (open && gap.length > 1))) {
      if (msg) last.message = last.message ? `${last.message} ${msg}` : msg;
      needsMessage = !last.message;
      open = true;
      continue;
    }
    if (!msg && !file) continue;
    out.push({
      severity: sev as Severity,
      file: file ? file.replace(/^\.\//, '') : null,
      line: ln ? Number(ln) : null,
      message: msg,
    });
    needsMessage = !msg;
    open = !!msg;
  }
  return out.filter((d) => d.message);
}

/**
 * Parses a BibTeX log (.blg): "Repeated entry---line 68 of file refs.bib" (with the entry's
 * first line after it) and "Warning--I didn't find a database entry for "key"".
 */
export function parseBibtexLog(log: string): Diagnostic[] {
  const out: Diagnostic[] = [];
  const lines = log.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const located = /^(.+?)---line (\d+) of file (.+?)\s*$/.exec(lines[i]);
    if (located) {
      const [, msg, ln, file] = located;
      const key = /^ : @\w+\s*[{(]\s*([^,\s]+)/.exec(lines[i + 1] ?? '')?.[1];
      const message = /^Repeated entry/.test(msg) && key
        ? `BibTeX: repeated entry "${key}". An entry with this key was already read (earlier in this file or from a .bib file listed before it); BibTeX ignores this copy, so it can be deleted.`
        : `BibTeX: ${msg}${key ? ` (entry "${key}")` : ''}`;
      out.push({ severity: 'warning', file, line: Number(ln), message });
      continue;
    }
    const warn = /^Warning--(.+)$/.exec(lines[i]);
    // apsrev's "jnrlst" notes are about the style file, not the bibliography
    if (warn && !/jnrlst/.test(warn[1])) out.push({ severity: 'warning', file: null, line: null, message: `BibTeX: ${warn[1]}` });
  }
  return out;
}

/** Parses "! Error" + "l.12" blocks in a classic TeX log. */
export function parseTexLog(log: string, mainFile: string): Diagnostic[] {
  const out: Diagnostic[] = [];
  const lines = log.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith('! ')) continue;
    let lineNo: number | null = null;
    for (let j = i + 1; j < Math.min(i + 12, lines.length); j++) {
      const m = /^l\.(\d+)/.exec(lines[j]);
      if (m) {
        lineNo = Number(m[1]);
        break;
      }
    }
    out.push({ severity: 'error', file: mainFile, line: lineNo, message: lines[i].slice(2) });
  }
  return out;
}

function dedupe(list: Diagnostic[]): Diagnostic[] {
  const seen = new Set<string>();
  return list.filter((d) => {
    const k = `${d.severity}|${d.file}|${d.line}|${d.message}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
