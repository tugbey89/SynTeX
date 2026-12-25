/**
 * The submission package: a .zip with exactly what a journal or arXiv needs to typeset the paper.
 * Only the files the document uses go in, comments are taken out on request, and the package is
 * compiled on its own before it's handed over, so a forgotten file shows up here and not in the
 * journal's system.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { parseBib } from '../../shared/bibtex.ts';
import { citations, commands, labels, lineAt, maskSource, references, stripComments } from '../../shared/latexText.ts';
import { dirOf, documentFiles, flatten, normalizePath } from '../../shared/project.ts';
import { compile, type CompileResult } from './compiler.ts';
import { HttpError, buildOutput, checkNewPath, safeJoin } from './paths.ts';
import { readTextFileSync } from './text.ts';
import { makeZip } from './zip.ts';

export interface PackageOptions {
  /** \input files put into the main file, so there's a single .tex */
  oneFile?: boolean;
  /** Comments (notes to co-authors, old text) taken out */
  stripComments?: boolean;
  /** The reference list written into the .tex instead of a .bib file */
  inlineBib?: boolean;
  /** The compiled PDF too */
  withPdf?: boolean;
}

export interface PackageCheck {
  level: 'error' | 'warning' | 'info' | 'ok';
  message: string;
  file?: string;
  line?: number;
}

export interface PackagePlan {
  /** The main file's name in the package */
  main: string;
  files: { name: string; source: string | null; size: number }[];
  checks: PackageCheck[];
  /** The package's file name */
  zip: string;
}

interface Built extends PackagePlan {
  data: { name: string; data: Buffer }[];
}

const GRAPHICS_EXT = ['.pdf', '.png', '.jpg', '.jpeg', '.eps', '.ps', '.svg', '.gif', '.PDF', '.PNG', '.JPG', '.JPEG', '.EPS'];
/** Files a class or style loads by itself: taken along when their name appears in the source */
const SUPPORT_EXT = /\.(clo|cfg|def|fd|bbx|cbx|dbx|lbx|ist|ldf|tfm|pfb|otf|ttf|lua)$/i;
const ENGINE_IF = /^if(?:XeTeX|xetex|LuaTeX|luatex|tutex|pdftex|PDFTeX|pdf)$/;

/** Reads the project's text files, each once; null for a file that isn't there (letter case counts). */
export function reader(dir: string, paths: Iterable<string>) {
  const known = new Set(paths);
  const cache = new Map<string, string | null>();
  return (path: string): string | null => {
    if (!known.has(path)) return null;
    let text = cache.get(path);
    if (text === undefined) {
      try {
        text = readTextFileSync(safeJoin(dir, path));
      } catch {
        text = null;
      }
      cache.set(path, text);
    }
    return text;
  };
}

/** What the package will hold and what's wrong with it. `paths`: every file of the project. */
export function buildPackage(
  dir: string,
  project: string,
  main: string,
  paths: string[],
  o: PackageOptions,
  { readData = true }: { readData?: boolean } = {},
): Built {
  const known = new Set(paths);
  const read = reader(dir, paths);
  if (!main.endsWith('.tex') || read(main) === null) throw new HttpError(404, `${main} isn't in the project`);
  const mainDir = dirOf(main);
  const checks: PackageCheck[] = [];
  const add = (level: PackageCheck['level'], message: string, file?: string, line?: number) => {
    if (!checks.some((c) => c.message === message)) checks.push({ level, message, ...(file ? { file } : {}), ...(line ? { line } : {}) });
  };
  const byLower = new Map(paths.map((p) => [p.toLowerCase(), p]));

  // --- The document's text ---
  const docs = documentFiles(main, read);
  const flatAll = flatten(main, read);
  const flat = o.oneFile ? flatAll : null;
  /** Project files written with a text of their own (the main file, and kept parts without comments) */
  const texts = new Map<string, string>();
  const parts = flat ? docs.filter((d) => d.path === main || flat.kept.includes(d.path)) : docs;
  for (const d of parts) {
    let text = d.path === main && flat ? flat.text : d.text;
    if (o.stripComments) text = stripComments(text);
    texts.set(d.path, text);
  }
  if (o.oneFile && flat?.kept.length) {
    add('info', `Kept as separate files, because the way they're included needs it: ${[...new Set(flat.kept)].join(', ')}.`);
  }
  for (const m of flatAll.missing) {
    const other = byLower.get(normalizePath(mainDir + m.name).toLowerCase()) ?? byLower.get(`${normalizePath(mainDir + m.name)}.tex`.toLowerCase());
    if (other) add('error', `\\input{${m.name}}: the file is called ${other}. Capital letters matter on the journal's server.`, m.file);
    else if (/[/]|\.tex$/.test(m.name)) add('error', `\\input{${m.name}}: this file isn't in the project.`, m.file);
    else add('info', `\\input{${m.name}} isn't in the project; that's fine if it comes with LaTeX.`, m.file);
  }

  // --- The files it uses ---
  const used = new Set<string>(texts.keys());
  const queue = [...docs.map((d) => ({ path: d.path, masked: d.masked }))];
  const scanned = new Set(queue.map((q) => q.path));
  const take = (path: string) => {
    if (used.has(path) || docs.some((d) => d.path === path)) return;
    used.add(path);
    if (/\.(sty|cls)$/i.test(path) && !scanned.has(path)) {
      scanned.add(path);
      queue.push({ path, masked: maskSource(read(path) ?? '') });
    }
  };
  const graphicsPaths = [''];
  for (const d of docs) {
    for (const c of commands(d.masked, ['graphicspath'])) {
      for (const m of c.args[0]?.body.matchAll(/\{([^{}]*)\}/g) ?? []) graphicsPaths.push(m[1].trim());
    }
  }
  const candidates = (name: string, exts: string[]): string[] => {
    const out: string[] = [];
    for (const g of graphicsPaths) {
      const p = normalizePath(mainDir + g + name);
      out.push(p, ...exts.map((e) => p + e));
    }
    return out;
  };
  const bibFiles: string[] = [];
  let hasBibliography = false;
  let bbl: string | null = null;
  const bblPath = buildOutput(dir, main, '.bbl');
  if (existsSync(bblPath)) bbl = readTextFileSync(bblPath);

  while (queue.length) {
    const { path, masked } = queue.shift()!;
    const at = (pos: number) => lineAt(masked, pos);
    const named = (cmds: string[], ext: string, onFound?: (p: string) => void) => {
      for (const c of commands(masked, cmds)) {
        for (const n of (c.args[0]?.body ?? '').split(',')) {
          const name = n.trim();
          if (!name) continue;
          const base = normalizePath(mainDir + name);
          const p = [base + ext, base].find((x) => known.has(x));
          if (!p) continue;
          take(p);
          onFound?.(p);
        }
      }
    };
    named(['documentclass', 'LoadClass', 'LoadClassWithOptions'], '.cls');
    named(['usepackage', 'RequirePackage', 'RequirePackageWithOptions'], '.sty');
    named(['bibliographystyle'], '.bst');
    named(['bibliography', 'addbibresource'], '.bib', (p) => bibFiles.push(p));
    if (docs.some((d) => d.path === path) && commands(masked, ['bibliography', 'printbibliography']).length) hasBibliography = true;
    for (const c of commands(masked, ['bibliography', 'addbibresource'])) {
      for (const n of (c.args[0]?.body ?? '').split(',')) {
        const name = n.trim();
        const p = normalizePath(mainDir + name);
        if (name && !name.includes('#') && !known.has(p) && !known.has(`${p}.bib`) && !/^https?:/.test(name) && !c.name.startsWith('add')) {
          add('warning', `The reference file ${name}.bib isn't in the project.`, path, at(c.from));
        }
      }
    }

    // Figures
    const figures: { name: string; from: number }[] = [];
    for (const c of commands(masked, ['includegraphics', 'includepdf', 'includesvg', 'pgfimage', 'includestandalone'])) {
      if (c.args[0]) figures.push({ name: c.args[0].body, from: c.from });
    }
    for (const c of commands(masked, ['begin'], 2)) {
      if (/^overpic\*?$/.test(c.args[0]?.body ?? '')) {
        const g = /^\\begin\{overpic\*?\}\s*(?:\[[^\]]*\])?\s*\{([^{}]*)\}/.exec(masked.slice(c.from, c.from + 400));
        if (g) figures.push({ name: g[1], from: c.from });
      }
    }
    for (const c of commands(masked, ['epsfig', 'psfig'])) {
      const f = /(?:file|figure)\s*=\s*([^,}]+)/.exec(c.args[0]?.body ?? '');
      if (f) figures.push({ name: f[1], from: c.from });
    }
    for (const f of figures) {
      const name = f.name.trim().replace(/^"|"$/g, '').replace(/^\{(.*)\}$/, '$1');
      if (!name || name.includes('#') || name.includes('\\')) continue;
      const list = candidates(name, [...GRAPHICS_EXT, '.tex']);
      const found = list.filter((p) => known.has(p));
      found.forEach(take);
      if (found.length || !docs.some((d) => d.path === path)) continue;
      const other = list.map((p) => byLower.get(p.toLowerCase())).find(Boolean);
      if (other) {
        take(other);
        add('error', `Figure ${name}: the file is called ${other}. Capital letters matter on the journal's server.`, path, at(f.from));
      } else if (!/^example-(image|grid)/.test(name)) add('error', `Figure ${name} isn't in the project.`, path, at(f.from));
    }

    // Anything else named with its extension: data for plots, listings, PDFs
    for (const m of masked.matchAll(/\{\s*"?([^{}"\n]+\.[A-Za-z0-9]{1,5})"?\s*\}/g)) {
      const p = normalizePath(mainDir + m[1].trim());
      if (known.has(p) && !p.endsWith('.tex')) take(p);
    }
    for (const p of paths) if (SUPPORT_EXT.test(p) && masked.includes(basename(p).replace(/\.[^.]+$/, ''))) take(p);
  }

  // --- The reference list ---
  const mainMasked = () => maskSource(texts.get(main)!);
  const biblatex = docs.some((d) => commands(d.masked, ['printbibliography', 'addbibresource']).length > 0);
  let inlined = false;
  if (hasBibliography && !bbl?.trim()) add('info', 'The reference list (.bbl) is made when the package is created.');
  if (o.inlineBib && hasBibliography) {
    const where = commands(mainMasked(), ['bibliography']);
    if (biblatex) add('warning', "The reference list can't go into the .tex: biblatex needs its own files. They're included instead.");
    else if (!where.length) add('warning', "The reference list can't go into the .tex, because \\bibliography is in another file. Choose a single .tex file too.");
    else if (bbl?.trim()) {
      const text = texts.get(main)!;
      const c = where.at(-1)!;
      texts.set(main, text.slice(0, c.from) + bbl.trim() + text.slice(c.end));
      inlined = true;
    } else if (!readData) {
      inlined = true; // preview plan before the first compile
    }
  }
  if (inlined) for (const b of new Set(bibFiles)) used.delete(b);

  // --- Checks on the text ---
  const usedKeys = docs.flatMap((d) => citations(d.masked).map((u) => ({ ...u, file: d.path, line: lineAt(d.masked, u.from) })));
  const own = new Set(docs.flatMap((d) => commands(d.masked, ['bibitem']).map((c) => c.args[0]?.body.trim() ?? '')));
  if (bibFiles.length || own.size) {
    const have = new Set([...own, ...[...new Set(bibFiles)].flatMap((b) => parseBib(read(b) ?? '').map((e) => e.key))]);
    const lower = new Set([...have].map((k) => k.toLowerCase()));
    for (const u of usedKeys) {
      if (u.key !== '*' && !have.has(u.key) && !lower.has(u.key.toLowerCase())) add('error', `\\cite{${u.key}}: no such reference; it's printed as "?".`, u.file, u.line);
    }
  }
  const defined = new Map<string, string>();
  for (const d of docs) {
    for (const l of labels(d.masked)) {
      if (defined.has(l.key)) add('warning', `The label ${l.key} is used twice; references to it may show the wrong number.`, d.path, lineAt(d.masked, l.from));
      defined.set(l.key, d.path);
    }
  }
  const externalRefs = docs.some((d) => commands(d.masked, ['externaldocument']).length > 0);
  // Labels can also be given in listings' options (label=lst:a)
  const optLabels = new Set(docs.flatMap((d) => [...d.text.matchAll(/label\s*=\s*\{?([^,\]}\s]+)/g)].map((m) => m[1])));
  for (const d of docs) {
    for (const r of references(d.masked)) {
      if (!defined.has(r.key) && !optLabels.has(r.key) && !externalRefs) add('error', `\\ref{${r.key}}: no such label; it's printed as "??".`, d.path, lineAt(d.masked, r.from));
    }
    const todo = /\\todo\b|\bTODO\b|\bFIXME\b|\bXXX\b/.exec(d.masked);
    if (todo) add('warning', `"${todo[0]}" is still in the text.`, d.path, lineAt(d.masked, todo.index));
    if (needsXeTeX(d.masked)) {
      add('warning', 'The paper loads fontspec (or another XeTeX-only package). arXiv and many journals use pdfLaTeX, where it stops with an error; load it only inside \\ifXeTeX … \\fi.', d.path);
    }
  }

  // --- Names in the package ---
  const all = [...used].sort((a, b) => (a === main ? -1 : b === main ? 1 : a.localeCompare(b)));
  // Paths are looked up from the main file's folder, so that becomes the package's top when nothing is outside it.
  const strip = mainDir && all.every((p) => p.startsWith(mainDir)) ? mainDir.length : 0;
  const nameOf = (p: string) => p.slice(strip);
  const data = all.map((p) => {
    const own = texts.get(p);
    if (own !== undefined) {
      const buf = Buffer.from(own, 'utf8');
      return { name: nameOf(p), source: p as string | null, size: buf.length, data: buf };
    }
    const full = safeJoin(dir, p);
    if (!readData) {
      let size = 0;
      try {
        size = statSync(full).size;
      } catch {
        size = 0;
      }
      return { name: nameOf(p), source: p as string | null, size, data: Buffer.alloc(0) };
    }
    const buf = readFileSync(full);
    return { name: nameOf(p), source: p as string | null, size: buf.length, data: buf };
  });
  const list: { name: string; source: string | null; size: number; data: Buffer }[] = data;
  if (hasBibliography && !inlined && bbl?.trim()) {
    const bblName = nameOf(main).replace(/\.tex$/i, '.bbl');
    const buf = Buffer.from(bbl, 'utf8');
    const idx = list.findIndex((f) => f.name === bblName);
    const entry = { name: bblName, source: null, size: buf.length, data: buf };
    if (idx >= 0) list[idx] = entry;
    else list.push(entry);
  }

  for (const f of list) {
    if (/[^\x21-\x7e]/.test(f.name)) add('warning', `${f.name}: spaces and accented letters in file names cause trouble in some submission systems.`);
  }
  const total = list.reduce((n, f) => n + f.size, 0);
  if (total > 50 * 1024 * 1024) add('warning', `The files add up to ${Math.round(total / 1024 / 1024)} MB; arXiv takes at most 50 MB.`);
  const left = paths.filter((p) => !used.has(p) && !docs.some((d) => d.path === p) && !bibFiles.includes(p) && !p.endsWith('.zip'));
  if (left.length) {
    add('info', `Left out, because the paper doesn't use ${left.length === 1 ? 'it' : 'them'}: ${left.slice(0, 8).join(', ')}${left.length > 8 ? ` and ${left.length - 8} more` : ''}.`);
  }
  const base = basename(main).replace(/\.tex$/i, '');
  return {
    main: nameOf(main),
    files: list.map((f) => ({ name: f.name, source: f.source, size: f.size })),
    checks,
    zip: `${base === 'main' ? project : base}-submission.zip`,
    data: list.map(({ name, data }) => ({ name, data })),
  };
}

/** A XeTeX-only package loaded outside an engine test */
function needsXeTeX(masked: string): boolean {
  for (const c of commands(masked, ['usepackage'])) {
    if (!/\b(fontspec|polyglossia|unicode-math|xeCJK|xltxtra|mathspec)\b/.test(c.args[0]?.body ?? '')) continue;
    const open: boolean[] = [];
    for (const m of masked.slice(0, c.from).matchAll(/\\(if[a-zA-Z@]*|fi)(?![a-zA-Z@])/g)) {
      if (m[1] === 'fi') open.pop();
      else open.push(ENGINE_IF.test(m[1]));
    }
    if (!open.includes(true)) return true;
  }
  return false;
}

/** Writes files into a new temporary folder and compiles them there. */
export async function compileApart<T>(
  files: { name: string; data: Buffer }[],
  main: string,
  then: (result: CompileResult, pdf: Buffer | null) => T | Promise<T>,
): Promise<T> {
  const stage = await mkdtemp(join(tmpdir(), 'syntex-package-'));
  try {
    for (const f of files) {
      const full = safeJoin(stage, f.name);
      await mkdir(dirname(full), { recursive: true });
      await writeFile(full, f.data);
    }
    const result = await compile(stage, main);
    const pdf = buildOutput(stage, main, '.pdf');
    return await then(result, result.pdf && existsSync(pdf) ? readFileSync(pdf) : null);
  } finally {
    // On Windows a file may still be held for a moment by the compiler that just ended
    await rm(stage, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  }
}

export interface PackageResult extends PackagePlan {
  /** The package in the project folder */
  path: string;
  full: string;
  size: number;
  /** Compiled on its own */
  test: { ok: boolean; problems: string[] };
}

/** Compiles the paper (for an up-to-date reference list), packs it, and tries the package on its own. */
export async function createPackage(dir: string, project: string, main: string, listPaths: () => Promise<string[]>, o: PackageOptions): Promise<PackageResult> {
  const first = await compile(dir, main);
  if (!first.ok || !first.pdf) {
    const why = first.diagnostics.find((d) => d.severity === 'error')?.message ?? 'see the log';
    throw new HttpError(422, `The paper doesn't compile, so it can't be packed yet: ${why}`);
  }
  const plan = buildPackage(dir, project, main, await listPaths(), o);
  const { test, pdf } = await compileApart(plan.data, plan.main, (r, pdf) => ({
    pdf,
    test: {
      ok: r.ok && !!pdf,
      problems: r.diagnostics.filter((d) => d.severity === 'error').map((d) => `${d.file ? `${d.file}${d.line ? `:${d.line}` : ''}: ` : ''}${d.message}`),
    },
  }));
  const entries = plan.data.map(({ name, data }) => ({ name, data }));
  if (o.withPdf && pdf) {
    const name = plan.main.replace(/\.tex$/i, '.pdf');
    const idx = entries.findIndex((e) => e.name === name);
    if (idx >= 0) entries[idx] = { name, data: pdf };
    else entries.push({ name, data: pdf });
    const fidx = plan.files.findIndex((f) => f.name === name);
    if (fidx >= 0) plan.files[fidx] = { name, source: null, size: pdf.length };
    else plan.files.push({ name, source: null, size: pdf.length });
  }
  checkNewPath(plan.zip);
  const full = safeJoin(dir, plan.zip);
  await writeFile(full, makeZip(entries));
  const { data: _data, ...rest } = plan;
  return { ...rest, path: plan.zip, full, size: statSync(full).size, test };
}
