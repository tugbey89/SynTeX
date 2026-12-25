import type { Completion, CompletionContext, CompletionResult } from '@codemirror/autocomplete';
import type { BibEntry } from '../../../shared/bibtex.ts';
import { commentStart } from './comments';
import { COMMAND_OPTIONS, ENVIRONMENT_OPTIONS } from './latexSnippets';

export interface CompletionData {
  bib: { file: string; entry: BibEntry }[];
  labels: { label: string; file: string }[];
}

const CITE_RE = /\\(?:[a-zA-Z]*cite[a-zA-Z]*|nocite)\*?(?:\[[^\]]*\]){0,2}\{([^}]*)$/;
const BEGIN_RE = /\\(?:begin|end)\{([a-zA-Z*]*)$/;
/** A command being typed: "\fr" (not after another backslash, which is a line break "\\"). */
const COMMAND_RE = /(?:^|[^\\])(\\[a-zA-Z]*)$/;
const REF_RE = /\\(?:ref|eqref|autoref|cref|Cref|pageref|nameref|vref|labelcref)\*?\{([^}]*)$/;

function shortAuthors(author: string): string {
  const names = author.split(/\s+and\s+/i).map((n) => (n.includes(',') ? n.split(',')[0] : n.trim().split(/\s+/).pop()));
  if (names.length > 2) return `${names[0]} et al.`;
  return names.join(' & ');
}

/**
 * Suggests reference keys inside \cite{…}, labels inside \ref{…}, environments after \begin{ and
 * commands (with their arguments as Tab stops) after \.
 */
export function latexCompletionSource(getData: () => CompletionData) {
  return (ctx: CompletionContext): CompletionResult | null => {
    const before = ctx.state.sliceDoc(Math.max(0, ctx.pos - 300), ctx.pos);

    const cite = CITE_RE.exec(before);
    if (cite) {
      const word = cite[1].slice(cite[1].lastIndexOf(',') + 1).trimStart();
      const options: Completion[] = getData().bib.map(({ entry }) => {
        const f = entry.fields;
        const author = f.author?.value ?? f.editor?.value ?? '';
        return {
          label: entry.key,
          type: 'text',
          detail: [author && shortAuthors(author), f.year?.value].filter(Boolean).join(', '),
          info: f.title?.value.replace(/[{}]/g, ''),
        };
      });
      return { from: ctx.pos - word.length, options, validFor: /^[^,}\s]*$/ };
    }

    const ref = REF_RE.exec(before);
    if (ref) {
      const word = ref[1].slice(ref[1].lastIndexOf(',') + 1).trimStart();
      const options: Completion[] = getData().labels.map((l) => ({
        label: l.label,
        type: 'variable',
        detail: l.file,
      }));
      return { from: ctx.pos - word.length, options, validFor: /^[^,}\s]*$/ };
    }

    const env = BEGIN_RE.exec(before);
    if (env) {
      const from = ctx.pos - env[1].length;
      // \end{ only needs the name; \begin{ gets the whole environment
      const isEnd = before.slice(0, before.length - env[1].length).endsWith('\\end{');
      const options = isEnd ? ENVIRONMENT_OPTIONS.map((o) => ({ label: o.label, type: o.type })) : ENVIRONMENT_OPTIONS;
      // Replace the "}" that closeBrackets put after the cursor, so it isn't doubled.
      const to = !isEnd && ctx.state.sliceDoc(ctx.pos, ctx.pos + 1) === '}' ? ctx.pos + 1 : ctx.pos;
      return { from, to, options, validFor: /^[a-zA-Z*]*$/ };
    }

    const command = COMMAND_RE.exec(before);
    if (command) {
      return { from: ctx.pos - command[1].length, options: COMMAND_OPTIONS, validFor: /^\\[a-zA-Z]*$/ };
    }
    return null;
  };
}

const LABEL_RE = /\\label\{([^}]+)\}/g;

export function extractLabels(text: string): string[] {
  const out: string[] = [];
  // Skip labels in comments, accounting for escaped \\% sequences.
  for (const line of text.split('\n')) {
    const cut = commentStart(line);
    const clean = cut < 0 ? line : line.slice(0, cut);
    for (const m of clean.matchAll(LABEL_RE)) out.push(m[1]);
  }
  return out;
}
