import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z } from 'zod';
import type { Check } from '../convert/journals.ts';
import type { Draft } from '../convert/parse.ts';
import { HttpError } from '../paths.ts';
import { FALLBACK, MODEL, checkStop, getClient } from './client.ts';

const MAX_SOURCE_CHARS = 400_000;

// --- 1. Fixing compile errors -------------------------------------------------

export interface FixInput {
  path: string;
  content: string;
  diagnostics: { severity: string; file: string | null; line: number | null; message: string }[];
  log?: string;
}

const FixSchema = z.object({
  explanation: z.string().describe('The cause of the error and the fix made, in English, 1-3 sentences.'),
  edits: z.array(
    z.object({
      start_line: z.number().int().describe('First line to replace (1-based, inclusive).'),
      end_line: z.number().int().describe('Last line to replace (inclusive).'),
      replacement: z.string().describe('Text that replaces these lines; line breaks as \\n.'),
    }),
  ),
});

export interface FixEdit {
  startLine: number;
  endLine: number;
  original: string;
  replacement: string;
}

const FIX_SYSTEM = `You fix LaTeX compilation errors in academic manuscripts compiled with Tectonic (XeTeX engine).
You receive one source file with line numbers and the compiler diagnostics.
- Make the smallest change that fixes the reported errors. Do not rewrite, reformat or "improve" anything else.
- Never change the scientific content, numbers, citations keys or labels unless the error is caused by them.
- Each edit replaces whole lines start_line..end_line (inclusive) with the replacement text. Edits must not overlap.
- Line numbers in diagnostics can point after the real cause (e.g. a missing brace earlier); look upward.
- If the error cannot be fixed in this file (missing package, missing image file, error in another file), return no edits and explain what the user should do.
- Write the explanation in English.`;

export async function fixCompileError(input: FixInput): Promise<{ explanation: string; edits: FixEdit[] }> {
  if (input.content.length > MAX_SOURCE_CHARS) throw new HttpError(413, 'The file is too large to fix with AI.');
  const lines = input.content.split('\n');
  const numbered = lines.map((l, i) => `${String(i + 1).padStart(5)}| ${l}`).join('\n');
  const diags = input.diagnostics
    .map((d) => `${d.severity}: ${d.file ?? '?'}${d.line != null ? `:${d.line}` : ''}: ${d.message}`)
    .join('\n');
  const logTail = input.log ? input.log.split('\n').slice(-60).join('\n') : '';

  const client = await getClient();
  const stream = client.beta.messages.stream({
    model: MODEL,
    max_tokens: 64000,
    ...FALLBACK,
    output_config: { effort: 'medium', format: betaZodOutputFormat(FixSchema) },
    system: FIX_SYSTEM,
    messages: [
      {
        role: 'user',
        content: `File: ${input.path}\n\n<source>\n${numbered}\n</source>\n\n<diagnostics>\n${diags}\n</diagnostics>${
          logTail ? `\n\n<compiler_output_tail>\n${logTail}\n</compiler_output_tail>` : ''
        }`,
      },
    ],
  });
  const msg = await stream.finalMessage();
  checkStop(msg);
  const out = msg.parsed_output;
  if (!out) throw new HttpError(502, 'Claude didn\'t return a valid fix.');

  // Validate line ranges; drop invalid or overlapping edits.
  const edits = [...out.edits]
    .filter((e) => e.start_line >= 1 && e.end_line >= e.start_line && e.end_line <= lines.length)
    .sort((a, b) => a.start_line - b.start_line);
  const clean: FixEdit[] = [];
  for (const e of edits) {
    const prev = clean.at(-1);
    if (prev && e.start_line <= prev.endLine) continue;
    const original = lines.slice(e.start_line - 1, e.end_line).join('\n');
    const replacement = e.replacement.replace(/\n$/, '');
    if (original === replacement) continue;
    clean.push({ startLine: e.start_line, endLine: e.end_line, original, replacement });
  }
  return { explanation: out.explanation, edits: clean };
}

// --- 2. Writing assistant (streaming) ---------------------------------------------

export const REWRITE_ACTIONS = {
  polish: 'Improve clarity, flow and academic tone for a physics/nanoscience journal (Physical Review, ACS). Keep the meaning, the level of hedging and roughly the same length.',
  grammar: 'Fix only grammar, spelling, punctuation and article (a/an/the) usage. Change nothing else.',
  shorten: 'Make the passage about 30% shorter without losing technical content, numbers or citations.',
  translate: 'Translate the passage into academic English suitable for a physics/nanoscience journal.',
} as const;
export type RewriteAction = keyof typeof REWRITE_ACTIONS | 'custom';

export interface RewriteInput {
  text: string;
  action: RewriteAction;
  instruction?: string;
  before?: string;
  after?: string;
}

const REWRITE_SYSTEM = `You are a copy editor for physics and nanoscience manuscripts written in LaTeX.
Rewrite the passage inside <passage> according to the task.
- Output only the revised passage as LaTeX source: no introduction, no explanation, no code fences.
- Keep every LaTeX command, environment, math expression, \\cite{...} key, \\ref{...} and \\label{...} exactly as written unless the task explicitly requires changing them.
- Do not add citations, numbers, results or claims that are not in the original passage.
- Keep the original language unless the task asks for a translation.
- The surrounding text (<before>, <after>) is context only; never repeat it in your output.`;

export type RewriteEvent =
  | { t: 'delta'; text: string }
  | { t: 'done'; text: string; warnings: string[] }
  | { t: 'error'; message: string };

export async function* rewrite(input: RewriteInput): AsyncGenerator<RewriteEvent> {
  if (!input.text.trim()) throw new HttpError(400, 'Select the text to edit first.');
  if (input.text.length > 40_000) throw new HttpError(413, 'The selection is too long; select one or a few paragraphs.');
  const task =
    input.action === 'custom'
      ? (input.instruction ?? '').trim()
      : REWRITE_ACTIONS[input.action as keyof typeof REWRITE_ACTIONS];
  if (!task) throw new HttpError(400, 'Describe what to do.');

  const client = await getClient();
  const ctx = (tag: string, s?: string) => (s?.trim() ? `<${tag}>\n${s.slice(-3000)}\n</${tag}>\n\n` : '');
  const stream = client.beta.messages.stream({
    model: MODEL,
    max_tokens: 64000,
    ...FALLBACK,
    output_config: { effort: 'medium' },
    system: REWRITE_SYSTEM,
    messages: [
      {
        role: 'user',
        content: `${ctx('before', input.before)}<passage>\n${input.text}\n</passage>\n\n${ctx('after', input.after?.slice(0, 3000))}<task>\n${task}\n</task>`,
      },
    ],
  });

  let text = '';
  for await (const ev of stream) {
    if (ev.type === 'content_block_delta' && ev.delta.type === 'text_delta') {
      text += ev.delta.text;
      yield { t: 'delta', text: ev.delta.text };
    }
  }
  const msg = await stream.finalMessage();
  checkStop(msg);
  const cleaned = stripFences(text);
  yield { t: 'done', text: cleaned, warnings: compareLatex(input.text, cleaned) };
}

function stripFences(s: string): string {
  const m = /^\s*```[a-z]*\n([\s\S]*?)\n```\s*$/.exec(s);
  return m ? m[1] : s.replace(/^\n+|\s+$/g, '');
}

/** Were citation keys, labels and math kept? */
export function compareLatex(before: string, after: string): string[] {
  const warnings: string[] = [];
  const keys = (s: string, re: RegExp) => {
    const out = new Set<string>();
    for (const m of s.matchAll(re)) for (const k of m[1].split(',')) if (k.trim()) out.add(k.trim());
    return out;
  };
  const diff = (a: Set<string>, b: Set<string>) => [...a].filter((x) => !b.has(x));
  const checks: [string, RegExp][] = [
    ['citations', /\\[a-zA-Z]*cite[a-zA-Z]*\*?(?:\[[^\]]*\]){0,2}\{([^}]*)\}/g],
    ['references', /\\(?:eq|auto|c|C|name)?ref\{([^}]*)\}/g],
    ['labels', /\\label\{([^}]*)\}/g],
  ];
  for (const [what, re] of checks) {
    const a = keys(before, re);
    const b = keys(after, re);
    const lost = diff(a, b);
    const added = diff(b, a);
    if (lost.length) warnings.push(`Lost ${what}: ${lost.join(', ')}`);
    if (added.length) warnings.push(`Added ${what}: ${added.join(', ')}`);
  }
  const math = (s: string) => (s.match(/\$[^$]+\$/g) ?? []).map((m) => m.replace(/\s+/g, ''));
  const lostMath = diff(new Set(math(before)), new Set(math(after)));
  if (lostMath.length) warnings.push(`Changed or lost math: ${lostMath.slice(0, 5).join(' ')}`);
  return warnings;
}

// --- 3. Journal-specific content review ---------------------------------------------

const ReviewSchema = z.object({
  summary: z.string().describe('Overall assessment, in English, 2-4 sentences.'),
  items: z.array(
    z.object({
      severity: z.enum(['major', 'minor', 'suggestion']),
      area: z.string().describe('Section or topic, e.g. "Abstract", "Introduction", "Figure 2", "Methods".'),
      message: z.string().describe('The problem, in English.'),
      quote: z.string().describe('A short verbatim quote from the problematic text (at most ~20 words); empty if none.'),
      suggestion: z.string().describe('A concrete suggestion, in English; include a proposed sentence if useful.'),
    }),
  ),
});
export type Review = z.infer<typeof ReviewSchema>;

const REVIEW_SYSTEM = `You are an experienced editor and referee for physics and nanoscience journals.
You review a manuscript draft against the target journal's expectations before submission.
- Focus on content and presentation issues that automatic checks cannot catch: clarity of the abstract, statement of novelty and significance, logical flow, claims not supported by the results, missing methodological details, inconsistent terminology or notation, figure/table references, and fit to the journal's scope and article type.
- Word counts, keyword counts, required section headings and bibliography completeness are already checked automatically (results are given); do not repeat them unless the content is affected.
- Be specific: quote the exact text you refer to (verbatim, short) so the author can find it.
- Do not invent facts about the work. If something is unclear, say what is missing.
- Order items by importance. Give at most 15 items.
- Write all messages and suggestions in English.`;

export async function reviewForJournal(
  journal: { name: string; articleType: string; reviewFocus: string },
  draft: Draft,
  fullBody: string,
  checks: Check[],
): Promise<Review> {
  const doc = `\\title{${draft.title}}\n\n\\begin{abstract}\n${draft.abstract}\n\\end{abstract}\n\nKeywords: ${draft.keywords.join('; ')}\n\n${fullBody}${
    draft.acknowledgments ? `\n\n[Acknowledgments]\n${draft.acknowledgments}` : ''
  }${draft.supportingInfo ? `\n\n[Supporting Information]\n${draft.supportingInfo}` : ''}`;
  if (doc.length > MAX_SOURCE_CHARS) throw new HttpError(413, 'The paper is too long for AI review.');
  const autoChecks = checks.map((c) => `[${c.level}] ${c.message}`).join('\n');

  const client = await getClient();
  const stream = client.beta.messages.stream({
    model: MODEL,
    max_tokens: 64000,
    ...FALLBACK,
    output_config: { effort: 'high', format: betaZodOutputFormat(ReviewSchema) },
    system: REVIEW_SYSTEM,
    messages: [
      {
        role: 'user',
        content: `<target_journal>\n${journal.name} — ${journal.articleType}\n${journal.reviewFocus}\n</target_journal>\n\n<automatic_checks>\n${autoChecks}\n</automatic_checks>\n\n<manuscript>\n${doc}\n</manuscript>`,
      },
    ],
  });
  const msg = await stream.finalMessage();
  checkStop(msg);
  if (!msg.parsed_output) throw new HttpError(502, 'Claude didn\'t return a valid review.');
  return msg.parsed_output;
}
