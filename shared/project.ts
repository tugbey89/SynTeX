/** Following a document's files: \input and friends, as TeX finds them. */
import { commands, groupAt, maskSource, skipSpace } from './latexText.ts';

export const dirOf = (path: string) => path.slice(0, path.lastIndexOf('/') + 1);

export function normalizePath(path: string): string {
  const out: string[] = [];
  for (const part of path.replace(/\\/g, '/').split('/')) {
    if (!part || part === '.') continue;
    if (part === '..' && out.length && out.at(-1) !== '..') out.pop();
    else out.push(part);
  }
  return out.join('/');
}

export interface Inclusion {
  from: number;
  end: number;
  kind: 'input' | 'include' | 'subfile' | 'import';
  /** As written */
  name: string;
  /** The project file, when it's there */
  path: string | null;
}

/** The files a text brings in with \input, \include, \subfile or \import. `mainDir`: the main file's folder ("" or "a/"). */
export function inclusions(masked: string, file: string, mainDir: string, has: (path: string) => boolean): Inclusion[] {
  const find = (name: string, bases: string[]): string | null => {
    const n = name.trim().replace(/^"|"$/g, '');
    for (const base of bases) {
      const p = normalizePath(base + n);
      if (p && has(`${p}.tex`)) return `${p}.tex`;
      if (p && has(p)) return p;
    }
    return null;
  };
  const out: Inclusion[] = [];
  for (const c of commands(masked, ['input', 'include', 'subfile', 'import', 'subimport'], 2)) {
    const star = masked[c.from + 1 + c.name.length] === '*' ? 1 : 0;
    const after = skipSpace(masked, c.from + 1 + c.name.length + star);
    if (c.name === 'import' || c.name === 'subimport') {
      if (c.args.length < 2) continue;
      const base = c.name === 'subimport' ? dirOf(file) : mainDir;
      const name = `${c.args[0].body.trim().replace(/\/?$/, '/')}${c.args[1].body.trim()}`;
      if (name.includes('#')) continue;
      out.push({ from: c.from, end: c.args[1].to + 1, kind: 'import', name, path: find(name, [base]) });
      continue;
    }
    const g = groupAt(masked, after);
    let name = g && masked[after] === '{' ? g.body.trim() : '';
    let end = g?.end ?? 0;
    if (!name && c.name === 'input') {
      // \input chapter1: plain TeX's way
      const bare = /^[^\s\\{}%[\]]+/.exec(masked.slice(after))?.[0];
      if (!bare) continue;
      name = bare;
      end = after + bare.length;
    }
    if (!name || name.includes('#')) continue;
    out.push({ from: c.from, end, kind: c.name as Inclusion['kind'], name, path: find(name, [mainDir, dirOf(file)]) });
  }
  return out;
}

export interface DocFile {
  path: string;
  text: string;
  masked: string;
}

/** The main file and every file it brings in, in reading order, each once. */
export function documentFiles(main: string, read: (path: string) => string | null | undefined): DocFile[] {
  const out: DocFile[] = [];
  const seen = new Set<string>();
  const walk = (path: string) => {
    const text = read(path);
    if (text == null || seen.has(path)) return;
    seen.add(path);
    const masked = maskSource(text);
    out.push({ path, text, masked });
    for (const i of inclusions(masked, path, dirOf(main), (p) => read(p) != null)) if (i.path) walk(i.path);
  };
  walk(main);
  return out;
}

/**
 * The document as one text: \input and \include replaced by the files' content. Files brought in
 * with \import or \subfile stay as they are (they change where further files are looked for).
 * `keep`: names the files that couldn't be put in.
 */
export function flatten(main: string, read: (path: string) => string | null | undefined): { text: string; inlined: string[]; kept: string[]; missing: { name: string; file: string }[] } {
  const inlined: string[] = [];
  const kept: string[] = [];
  const missing: { name: string; file: string }[] = [];
  const mainDir = dirOf(main);
  const walk = (path: string, text: string, stack: string[]): string => {
    const masked = maskSource(text);
    let out = '';
    let at = 0;
    for (const inc of inclusions(masked, path, mainDir, (p) => read(p) != null)) {
      if (inc.from < at) continue;
      if (!inc.path) {
        missing.push({ name: inc.name, file: path });
        continue;
      }
      if (inc.kind === 'import' || inc.kind === 'subfile' || stack.includes(inc.path)) {
        kept.push(inc.path);
        continue;
      }
      // \endinput ends that file before we recurse into any \input after it.
      let rawChild = read(inc.path)!;
      const stop = /\\endinput\b/.exec(maskSource(rawChild));
      if (stop) rawChild = rawChild.slice(0, stop.index);
      let body = walk(inc.path, rawChild, [...stack, inc.path]);
      if (!body.endsWith('\n')) body += '\n';
      inlined.push(inc.path);
      out += text.slice(at, inc.from) + (inc.kind === 'include' ? `\\clearpage\n${body}\\clearpage\n` : body);
      at = inc.end;
      // The file's own last line break stands for the one after \input{…}
      if (text[at] === '\n') at++;
    }
    return out + text.slice(at);
  };
  const root = read(main) ?? '';
  // \includeonly picks chapters by name: the files have to stay
  const only = commands(maskSource(root), ['includeonly']).length > 0;
  if (only) {
    for (const f of documentFiles(main, read)) if (f.path !== main) kept.push(f.path);
    return { text: root, inlined, kept, missing };
  }
  return { text: walk(main, root, [main]), inlined, kept, missing };
}
