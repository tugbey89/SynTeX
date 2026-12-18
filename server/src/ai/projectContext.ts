/**
 * The project's files, for a writing-assistant instruction that refers to them ("add the authors
 * from CxNy.tex") and for questions about the project. The AI only reads them.
 */

/** Characters of file contents sent at most (about 35k tokens), so a request stays affordable. */
export const PROJECT_CONTEXT_BUDGET = 140_000;

export interface ProjectFile {
  path: string;
  text: string;
}

export interface ProjectContext {
  /** The <project> block for the prompt, or '' when there is nothing to add */
  block: string;
  /** Files whose contents were sent (in full or cut short) */
  included: string[];
  /** Text files that didn't fit or weren't relevant; only their names were sent */
  omitted: string[];
}

const stem = (path: string) => (path.split('/').pop() ?? path).replace(/\.[^.]+$/, '');

/** Does the instruction name this file (by path, file name, or file name without extension)? */
export function mentions(instruction: string, path: string): boolean {
  const text = instruction.toLowerCase();
  const base = (path.split('/').pop() ?? path).toLowerCase();
  const names = new Set([path.toLowerCase(), base]);
  const s = stem(path).toLowerCase();
  if (s.length >= 3) names.add(s); // "main", "intro", "CxNy"; not "a" or "si"
  for (const name of names) {
    const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // Not inside a longer word: "si" doesn't match "simulation"
    if (new RegExp(`(^|[^\\p{L}\\p{N}_])${esc}($|[^\\p{L}\\p{N}_])`, 'u').test(text)) return true;
  }
  return false;
}

/**
 * Picks what fits in the budget, in this order: files the instruction names, the file being
 * edited, then the other .tex files. Other text files (.bib, .sty, .cls…) are sent only when
 * named, as they are long and rarely needed.
 *
 * For a question, the .bib files follow the .tex files ("which references aren't cited?"), and the
 * names of the files that can't be read as text (figures, PDFs; `binaries`) are listed as well.
 */
export function projectContext(
  files: ProjectFile[],
  opts: { current?: string; instruction: string; budget?: number; question?: boolean; binaries?: string[] },
): ProjectContext {
  let left = opts.budget ?? PROJECT_CONTEXT_BUDGET;
  const named = files.filter((f) => mentions(opts.instruction, f.path));
  const current = files.filter((f) => f.path === opts.current && !named.includes(f));
  const tex = files.filter((f) => /\.tex$/i.test(f.path) && !named.includes(f) && !current.includes(f));

  const bib = opts.question ? files.filter((f) => /\.bib$/i.test(f.path) && !named.includes(f) && !current.includes(f)) : [];

  const parts: string[] = [];
  const included: string[] = [];
  const add = (f: ProjectFile, cutIfLong: boolean) => {
    if (f.text.length <= left) {
      parts.push(`<file path="${f.path}">\n${f.text}\n</file>`);
      left -= f.text.length;
    } else if (cutIfLong && left > 2000) {
      parts.push(`<file path="${f.path}" truncated="true">\n${f.text.slice(0, left)}\n[… the rest of this file was cut to fit]\n</file>`);
      left = 0;
    } else return;
    included.push(f.path);
  };
  for (const f of named) add(f, true);
  for (const f of current) add(f, true);
  for (const f of tex) add(f, false);
  for (const f of bib) add(f, false);

  const omitted = files.map((f) => f.path).filter((p) => !included.includes(p));
  const binaries = opts.binaries ?? [];
  if (!included.length && !(opts.question && (omitted.length || binaries.length))) return { block: '', included, omitted };
  const list = omitted.length ? `\nOther text files in the project (contents not included): ${omitted.join(', ')}` : '';
  const others = binaries.length ? `\nFigures, PDFs and other files that can't be read here (names only): ${binaries.slice(0, 500).join(', ')}` : '';
  const editing = opts.current ? `\n${opts.question ? 'The file open in the editor is' : 'The passage is from'} ${opts.current}.` : '';
  return {
    block: `<project>${editing}${list}${others}\n\n${parts.join('\n\n')}\n</project>`,
    included,
    omitted,
  };
}
