import assert from 'node:assert/strict';
import { test } from 'node:test';
import { markChanges } from '../../shared/markChanges.ts';

const doc = (body: string, pre = '') => `\\documentclass{article}${pre}\n\\begin{document}\n${body}\n\\end{document}\n`;
const marked = (a: string, b: string, level?: 'full' | 'plain-deletions' | 'additions') => {
  const t = markChanges(doc(a), doc(b), level).tex;
  return t.slice(t.indexOf('\\begin{document}') + 17, t.indexOf('\n\\end{document}'));
};

test('changed words are marked, unchanged text stays as it was', () => {
  assert.equal(marked('The old method is good.', 'The new method is good.'), 'The \\DIFdel{old} \\DIFadd{new} method is good.');
  assert.equal(marked('Same text.', 'Same text.'), 'Same text.');
  const r = markChanges(doc('one two three'), doc('one three four five'));
  assert.deepEqual([r.added, r.deleted], [2, 1]);
});

test('comments and line breaks are not changes', () => {
  const r = markChanges(doc('a b % note\nc'), doc('a\nb c'));
  assert.deepEqual([r.added, r.deleted], [0, 0]);
});

test('headings are marked inside, formulas and citations whole', () => {
  assert.equal(marked('\\section{Method}', '\\section{Methods used}'), '\\section{\\DIFdel{Method} \\DIFadd{Methods used}}');
  assert.equal(marked('Here $a+b$ is.', 'Here $a+c$ is.'), 'Here \\DIFdelx{$a+b$} \\DIFadd{$a+c$} is.');
  assert.equal(marked('Known fact~\\cite{x}.', 'Known fact~\\cite{x,y}.'), 'Known fact~\\DIFdel{[x]} \\DIFadd{\\cite{x,y}}.');
});

test('a deleted equation loses its number and label', () => {
  const out = marked('Text here.\n\\begin{equation}\nE=mc \\label{e}\n\\end{equation}', 'Text here.');
  assert.ok(out.includes('\\[E=mc\\]') && !out.includes('\\label'));
  assert.ok(marked('T.\n\\[x\\]', 'T.', 'plain-deletions').includes('[formula]'));
  assert.ok(!marked('Old words go. Kept.', 'Kept.', 'additions').includes('Old'));
});

test('nothing is printed before the first \\item', () => {
  const out = marked('\\begin{itemize}\n\\item old thing entirely\n\\item kept one\n\\end{itemize}', '\\begin{itemize}\n\\item kept one\n\\end{itemize}');
  const list = out.slice(out.indexOf('\\begin{itemize}') + 15);
  assert.ok(list.trimStart().startsWith('\\item'), out);
});

test('only the changed cells of a table are coloured', () => {
  const t = (v: string) => `\\begin{table}\\caption{C}\\begin{tabular}{ll}\\hline\na & 1 \\\\\nb & ${v} \\\\\n\\hline\\end{tabular}\\end{table}`;
  const out = marked(t('2'), t('3'));
  assert.ok(out.includes('{\\color{DIFblue}3}'));
  assert.ok(!out.includes('{\\color{DIFblue}a}') && !out.includes('{\\color{DIFblue}1}'));
});

test('commands only the earlier version had still work', () => {
  const t = markChanges(doc('Uses \\foo here', '\\newcommand{\\foo}{F}'), doc('Uses here')).tex;
  assert.ok(t.includes('\\providecommand{\\foo}{F}'));
  assert.throws(() => markChanges('no document', doc('x')), /no \\begin\{document\}/);
});
