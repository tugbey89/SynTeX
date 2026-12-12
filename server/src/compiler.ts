import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, stat } from 'node:fs/promises';
import path, { basename, isAbsolute, join, resolve, sep } from 'node:path';
import { BUILD_SUBDIR, ROOT } from './paths.ts';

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

/** Looks for Tectonic in order: the TECTONIC environment variable, ./bin/tectonic(.exe), PATH. */
export function findTectonic(): string | null {
  const candidates = [process.env.TECTONIC, resolve(ROOT, 'bin', EXE), 'tectonic'];
  for (const c of candidates) {
    if (!c) continue;
    if ((isAbsolute(c) || c.includes('/') || c.includes(sep)) && !existsSync(c)) continue;
    const r = spawnSync(c, ['--version'], { encoding: 'utf8' });
    if (r.status === 0) return c;
  }
  return null;
}

export function tectonicVersion(bin: string): string {
  return spawnSync(bin, ['--version'], { encoding: 'utf8' }).stdout.trim();
}

// Queues compiles per project; two compiles never run at once.
const queues = new Map<string, Promise<unknown>>();

export function compile(projectPath: string, mainFile: string): Promise<CompileResult> {
  const prev = queues.get(projectPath) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(() => runTectonic(projectPath, mainFile));
  queues.set(projectPath, next);
  return next;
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

  const outDir = join(projectPath, BUILD_SUBDIR);
  await mkdir(outDir, { recursive: true });
  const started = Date.now();

  const args = ['--outdir', outDir, '--synctex', '--keep-logs', '--keep-intermediates', mainFile];
  const output = await new Promise<{ code: number | null; text: string }>((res) => {
    const child = spawn(bin, args, { cwd: projectPath });
    let text = '';
    child.stdout.on('data', (d) => (text += d));
    child.stderr.on('data', (d) => (text += d));
    // Windows builds of Tectonic end lines with \r\n.
    child.on('close', (code) => res({ code, text: text.replace(/\r\n/g, '\n') }));
    child.on('error', (err) => res({ code: -1, text: String(err) }));
  });

  const pdfPath = join(outDir, basename(mainFile).replace(/\.tex$/, '.pdf'));
  const logPath = join(outDir, basename(mainFile).replace(/\.tex$/, '.log'));
  const pdfExists = existsSync(pdfPath) && (await stat(pdfPath)).mtimeMs >= started - 1000;

  const diagnostics = parseTectonicOutput(output.text);
  if (output.code !== 0 && !diagnostics.some((d) => d.severity === 'error')) {
    // If Tectonic didn't print the error, look at the TeX log file.
    const log = existsSync(logPath) ? (await readFile(logPath, 'utf8')).replace(/\r\n/g, '\n') : '';
    diagnostics.push(...parseTexLog(log, mainFile));
  }
  for (const d of diagnostics) if (d.file) d.file = projectRelative(projectPath, d.file);

  return {
    ok: output.code === 0,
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
    const rel = p.relative(projectPath, file).split(p.sep).join('/');
    if (!rel.startsWith('..') && !p.isAbsolute(rel)) f = rel;
  }
  return f;
}

/** Parses lines like "error: main.tex:12: Undefined control sequence". */
export function parseTectonicOutput(text: string): Diagnostic[] {
  const out: Diagnostic[] = [];
  let prevWasFileless = false;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    const m = /^(error|warning):\s+(?:(.+?):(\d+):\s*)?(.*)$/.exec(line);
    if (!m) {
      prevWasFileless = false;
      continue;
    }
    const [, sev, file, ln, msg] = m;
    // Tectonic summary lines such as "halted on potentially-recoverable error"
    if (/^(the (Xe)?TeX engine had an|halted on|something bad happened inside)/i.test(msg)) continue;
    const last = out[out.length - 1];
    // Multi-line warnings start each line with "warning:"; join them into one message.
    if (!file && prevWasFileless && last && last.severity === sev) {
      if (msg) last.message += ` ${msg}`;
      continue;
    }
    if (!msg) continue;
    out.push({
      severity: sev as Severity,
      file: file ? file.replace(/^\.\//, '') : null,
      line: ln ? Number(ln) : null,
      message: msg,
    });
    prevWasFileless = !file;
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
