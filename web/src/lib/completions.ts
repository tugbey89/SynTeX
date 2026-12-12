import type { Completion, CompletionContext, CompletionResult } from '@codemirror/autocomplete';
import type { BibEntry } from '../../../shared/bibtex.ts';

export interface CompletionData {
  bib: { file: string; entry: BibEntry }[];
  labels: { label: string; file: string }[];
}

const CITE_RE = /\\(?:[a-zA-Z]*cite[a-zA-Z]*|nocite)\*?(?:\[[^\]]*\]){0,2}\{([^}]*)$/;
const REF_RE = /\\(?:ref|eqref|autoref|cref|Cref|pageref|nameref|vref|labelcref)\*?\{([^}]*)$/;

function shortAuthors(author: string): string {
  const names = author.split(/\s+and\s+/i).map((n) => (n.includes(',') ? n.split(',')[0] : n.trim().split(/\s+/).pop()));
  if (names.length > 2) return `${names[0]} vd.`;
  return names.join(' & ');
}

/** \cite{…} içinde kaynak anahtarlarını, \ref{…} içinde etiketleri önerir. */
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
    return null;
  };
}

const LABEL_RE = /\\label\{([^}]+)\}/g;

export function extractLabels(text: string): string[] {
  const out: string[] = [];
  // Yorum satırlarındaki etiketleri atla
  const clean = text.replace(/(^|[^\\])%.*$/gm, '$1');
  for (const m of clean.matchAll(LABEL_RE)) out.push(m[1]);
  return out;
}
