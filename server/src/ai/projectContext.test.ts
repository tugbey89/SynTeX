import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rewritePrompt, rewriteResult } from './features.ts';
import { mentions, projectContext } from './projectContext.ts';

const files = [
  { path: 'CxNy.tex', text: '\\author{Ayşe Yılmaz}\n\\affiliation{Hacettepe University}' },
  { path: 'SI.tex', text: '\\title{Supporting Information}\n\\author{}' },
  { path: 'sections/intro.tex', text: 'Intro text.' },
  { path: 'refs.bib', text: '@article{a, title={A}}' },
  { path: 'achemso.cls', text: 'x'.repeat(50_000) },
];

test('a file is named by path, file name or file name without extension, not inside a word', () => {
  assert.ok(mentions("CxNy.tex'deki yazarları SI'a ekle", 'CxNy.tex'));
  assert.ok(mentions('copy the authors from cxny', 'CxNy.tex'));
  assert.ok(mentions('use sections/intro.tex', 'sections/intro.tex'));
  assert.ok(mentions('use the intro', 'sections/intro.tex'));
  assert.ok(mentions('add the entry from refs.bib', 'refs.bib'));
  assert.ok(!mentions('make the simulation part shorter', 'SI.tex'), 'a short name inside a word');
  assert.ok(!mentions('fix the introduction', 'sections/intro.tex'), 'not part of a longer word');
  assert.ok(!mentions('polish this', 'CxNy.tex'));
});

test('project context: named files and the edited file first, other .tex next, other files only when named', () => {
  const c = projectContext(files, { current: 'SI.tex', instruction: "CxNy.tex'deki yazarları SI'a ekle" });
  assert.deepEqual(c.included, ['CxNy.tex', 'SI.tex', 'sections/intro.tex']);
  assert.deepEqual(c.omitted, ['refs.bib', 'achemso.cls']);
  assert.match(c.block, /^<project>\nThe passage is from SI\.tex\.\nOther text files in the project \(contents not included\): refs\.bib, achemso\.cls\n/);
  assert.match(c.block, /<file path="CxNy\.tex">\n\\author\{Ayşe Yılmaz\}\n\\affiliation\{Hacettepe University\}\n<\/file>/);

  const bib = projectContext(files, { current: 'SI.tex', instruction: 'add the reference from refs.bib' });
  assert.deepEqual(bib.included, ['refs.bib', 'SI.tex', 'CxNy.tex', 'sections/intro.tex']);

  // A named file longer than the budget is cut; an unnamed one that doesn't fit is left out
  const small = projectContext(files, { current: 'SI.tex', instruction: 'use achemso.cls', budget: 10_000 });
  assert.equal(small.included[0], 'achemso.cls');
  assert.match(small.block, /<file path="achemso\.cls" truncated="true">/);
  assert.deepEqual(small.omitted, ['CxNy.tex', 'SI.tex', 'sections/intro.tex', 'refs.bib']);

  assert.deepEqual(projectContext([], { instruction: 'x' }), { block: '', included: [], omitted: [] });
});

test('rewrite: project files only with a custom instruction; "can\'t do it" is not offered as text', () => {
  const context = projectContext(files, { current: 'SI.tex', instruction: 'add the authors from CxNy.tex' });
  const custom = rewritePrompt({ text: '\\author{}', action: 'custom', instruction: 'add the authors from CxNy.tex', context });
  assert.ok(custom.context);
  assert.match(custom.prompt.user, /^<project>[\s\S]*Ayşe Yılmaz[\s\S]*<\/project>\n\n<passage>\n\\author\{\}\n<\/passage>\n\n<task>\nadd the authors from CxNy\.tex\n<\/task>$/);
  const polish = rewritePrompt({ text: 'Some text.', action: 'polish', context });
  assert.equal(polish.context, null);
  assert.doesNotMatch(polish.prompt.user, /<project>/);

  assert.deepEqual(rewriteResult('a', 'SYNTEX-CANNOT: CxNy.tex is not in the project.'), { t: 'cannot', message: 'CxNy.tex is not in the project.' });
  assert.deepEqual(rewriteResult('a', '```latex\n\\author{Ayşe}\n```'), { t: 'done', text: '\\author{Ayşe}', warnings: [] });
});
