import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parseInline, parseMarkdown } from '../../../shared/markdown.ts';
import { describePassage, paragraphAround } from '../../../shared/pdfPassage.ts';
import { chatMessage } from './agentChat.ts';
import { askPrompt, recentTurns } from './features.ts';
import { projectContext } from './projectContext.ts';

const files = [
  { path: 'main.tex', text: 'See \\cite{a}.' },
  { path: 'refs.bib', text: '@article{a, title={A}}\n@article{b, title={B}}' },
  { path: 'style.cls', text: 'CLASS' },
];

test('question context: .bib files are read too, figures are listed by name', () => {
  const c = projectContext(files, { current: 'main.tex', instruction: 'which references are unused?', question: true, binaries: ['fig1.png'] });
  assert.deepEqual(c.included, ['main.tex', 'refs.bib']);
  assert.deepEqual(c.omitted, ['style.cls']);
  assert.match(c.block, /The file open in the editor is main\.tex\./);
  assert.match(c.block, /names only\): fig1\.png\n/);
  // Nothing readable: the AI still learns which files there are
  const none = projectContext([], { instruction: 'x', question: true, binaries: ['paper.pdf'] });
  assert.match(none.block, /paper\.pdf/);
});

test('question prompt: files, selection, conversation, then the question', () => {
  const context = projectContext(files, { instruction: 'x', question: true });
  const { user } = askPrompt({ question: ' And b? ', history: [{ question: 'Is a cited?', answer: 'Yes.' }], selection: 'some text', context });
  assert.match(
    user,
    /^<project>[\s\S]*<\/project>\n\n<selection>\nsome text\n<\/selection>\n\n<conversation>\n<question>\nIs a cited\?\n<\/question>\n<answer>\nYes\.\n<\/answer>\n<\/conversation>\n\n<question>\nAnd b\?\n<\/question>$/,
  );
  assert.equal(askPrompt({ question: 'Hi' }).user, '<question>\nHi\n</question>');
  assert.throws(() => askPrompt({ question: '  ' }), /Write a question/);
  assert.equal(recentTurns(Array.from({ length: 15 }, (_, i) => ({ question: `${i}`, answer: '' })))[0].question, '5');
  assert.deepEqual(recentTurns('nonsense'), []);
  assert.deepEqual(recentTurns([null, { question: 1 }]), []);
});

test('a passage selected in the PDF: as printed, its sentence, and the LaTeX around it', () => {
  const tex = 'Intro.\n\nThe gap is $E_g$,\nas in \\cite{a}.\n\nNext.';
  // SyncTeX may name only the last line, or the empty line after the paragraph
  for (const line of [3, 4, 5]) assert.deepEqual(paragraphAround(tex, line, line), { fromLine: 3, toLine: 4, text: 'The gap is $E_g$,\nas in \\cite{a}.' });
  assert.equal(paragraphAround(tex, 1, 99)!.toLine, 6);
  assert.equal(paragraphAround('\n\n', 2, 2), null);
  const pdf = { text: 'Eg', page: 3, sentence: 'The gap is Eg , as in [1].', source: { file: 'a.tex', ...paragraphAround(tex, 4, 4)! } };
  const { user } = askPrompt({ question: 'What is this?', pdf });
  assert.match(user, /^<selection>\nSelected in the compiled PDF, page 3 [^\n]*:\n<<<\nEg\n>>>\nIt stands in this sentence:[\s\S]*\(a\.tex, about lines 3–4\):\n<<<\nThe gap is \$E_g\$,[\s\S]*<\/selection>\n\n<question>/);
  assert.match(chatMessage({ message: 'why?', session: 's', pdf }), /^Selected in the compiled PDF, page 3 [\s\S]*Request: why\?$/);
  assert.equal(describePassage({ text: ' ', page: 1 }), '');
  assert.equal(describePassage({ text: 5, page: 'x', source: 7 } as never), '');
});

test('questions use the model chosen for "your own instruction" until they have their own', async () => {
  process.env.SYNTEX_SETTINGS = join(mkdtempSync(join(tmpdir(), 'syntex-')), 'settings.json');
  const { getRoutes, setRoute } = await import('./client.ts');
  await setRoute('custom', { via: 'agent', agent: 'claude' });
  assert.deepEqual((await getRoutes()).ask, { via: 'agent', agent: 'claude' });
  await setRoute('ask', { via: 'api', model: 'claude-haiku-5-5' });
  assert.deepEqual((await getRoutes()).ask, { via: 'api', model: 'claude-haiku-5-5' });
});

test('Markdown of answers: blocks', () => {
  assert.deepEqual(parseMarkdown('Two are unused:\n- `b` in\n  refs.bib\n  - nested\n1. one\n\n## Fix\n```latex\n\\cite{b}\n\n% $x$\n```\nDone.'), [
    { t: 'p', text: 'Two are unused:' },
    { t: 'item', text: '`b` in\nrefs.bib', marker: '•', depth: 0 },
    { t: 'item', text: 'nested', marker: '•', depth: 1 },
    { t: 'item', text: 'one', marker: '1.', depth: 0 },
    { t: 'heading', text: 'Fix' },
    { t: 'code', text: '\\cite{b}\n\n% $x$' },
    { t: 'p', text: 'Done.' },
  ]);
  assert.deepEqual(parseMarkdown('```\nstill being writ'), [{ t: 'code', text: 'still being writ' }]);
  assert.deepEqual(parseMarkdown('$$\nE=mc^2\n$$\nso'), [{ t: 'math', text: '\nE=mc^2\n' }, { t: 'p', text: 'so' }]);
  assert.deepEqual(parseMarkdown('$$E=mc^2$$'), [{ t: 'math', text: 'E=mc^2' }]);
});

test('Markdown of answers: inline code, math and emphasis; prices and lone signs stay text', () => {
  assert.deepEqual(parseInline('**Yes**, `$a$` and $x_1$, *maybe*'), [
    { t: 'bold', text: 'Yes' },
    { t: 'text', text: ', ' },
    { t: 'code', text: '$a$' },
    { t: 'text', text: ' and ' },
    { t: 'math', text: 'x_1', display: false },
    { t: 'text', text: ', ' },
    { t: 'italic', text: 'maybe' },
  ]);
  assert.deepEqual(parseInline('[main.tex](file:///p/main.tex#L18): ok'), [
    { t: 'code', text: 'main.tex' },
    { t: 'text', text: ': ok' },
  ]);
  for (const s of ['costs $4 / $20', '2 * 3 * 4', 'a ** b', 'file_name_x', '<b>hi</b>']) assert.deepEqual(parseInline(s), [{ t: 'text', text: s }]);
});
