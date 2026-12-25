// Tools of the interface that work on text alone: search, notes, reference check, tables, word count, spelling.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkBibliography, removeEntries } from '../../shared/bibCheck.ts';
import { diffWords } from '../../shared/diff.ts';
import { detectLanguage } from '../../shared/languages.ts';
import { maskSource } from '../../shared/latexText.ts';
import { NOTES_DIR, anchorAt, locateAnchor, noteThreads } from '../../shared/notes.ts';
import { findInGlyphs, layoutGlyphs } from '../../shared/pdfWords.ts';
import { findMatches, queryRegExp, replaceMatches } from '../../shared/projectSearch.ts';
import { nonProse } from '../../shared/prose.ts';
import { escapeCell, guessColumns, parseCells, tableAt, tableToLatex, type FoundTable } from '../../shared/table.ts';
import { countDocument } from '../../shared/wordCount.ts';
import { buildOutline } from '../../web/src/lib/outline.ts';
import { addNote, moveNotes, readNotes } from './notes.ts';

test('search: places, whole words, regular expressions', () => {
  const text = 'Gap here\nband-gap and gaps\nGAP';
  const find = (q: Parameters<typeof queryRegExp>[0]) => findMatches(text, queryRegExp(q)!);
  assert.deepEqual(find({ text: 'gap' }).map((m) => m.line), [1, 2, 2, 3]);
  assert.deepEqual(find({ text: 'gap', wholeWord: true, matchCase: true }).map((m) => [m.line, m.before]), [[2, 'band-']]);
  assert.equal(find({ text: 'band-gap' }).length, 1);
  assert.equal(find({ text: '^gap', regex: true }).length, 2);
  assert.throws(() => queryRegExp({ text: '(', regex: true }));
  assert.equal(queryRegExp({ text: '' }), null);
  assert.equal(findMatches('şık ışık', queryRegExp({ text: 'şık', wholeWord: true })!).length, 1);
});

test('replace: plain text is taken as it is, groups work in regular expressions', () => {
  const lit = queryRegExp({ text: 'a.b' })!;
  assert.deepEqual(replaceMatches('a.b axb a.b', lit, '$1\\t', false), { text: '$1\\t axb $1\\t', count: 2 });
  assert.equal(replaceMatches('a.b a.b', lit, 'X', false, 4).text, 'a.b X');
  assert.equal(replaceMatches('\\bf{x}', queryRegExp({ text: '\\\\bf\\{(.*?)\\}', regex: true })!, '\\textbf{$1}', true).text, '\\textbf{x}');
});

test('notes find their words again', () => {
  const text = 'One sentence here. The band gap is wide. Another sentence follows it.';
  const at = text.indexOf('band gap');
  const a = anchorAt(text, at, at + 8);
  const moved = `New start, band gap too.\n\n${text}`;
  assert.equal(locateAnchor(moved, a)!.from, moved.lastIndexOf('band gap'));
  const edited = text.replace('band gap', 'electronic gap');
  assert.equal(edited.slice(...Object.values(locateAnchor(edited, a)!) as [number, number]), 'electronic gap');
  assert.equal(locateAnchor('Something else entirely.', a), null);
});

test('notes: threads from separate files, damaged ones left out', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'syntex-notes-'));
  try {
    const anchor = { quote: 'q', before: '', after: '', line: 1 };
    const n = await addNote(dir, { type: 'note', thread: '', by: 'A', file: 'a.tex', text: 'Why?', anchor }, 1000);
    await addNote(dir, { type: 'reply', thread: n.id, by: 'B', text: 'Because' }, 2000);
    await addNote(dir, { type: 'resolve', thread: n.id, by: 'A' }, 3000);
    await moveNotes(dir, [['a.tex', 'sec/a.tex']]);
    writeFileSync(join(dir, NOTES_DIR, '0000000004000-aaaaaaaa.json'), '{"type":"note"');
    const [t] = noteThreads(await readNotes(dir));
    assert.deepEqual([t.file, t.replies[0].text, t.resolved?.by], ['sec/a.tex', 'Because', 'A']);
    await assert.rejects(addNote(dir, { type: 'reply', thread: 'nope', by: 'B', text: 'x' }), /gone/);
    await assert.rejects(addNote(dir, { type: 'note', thread: '', by: 'A', file: 'a.tex', text: '  ', anchor }), /empty/);
    await addNote(dir, { type: 'delete', thread: n.id, by: 'A' });
    assert.equal(noteThreads(await readNotes(dir)).length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('reference check', () => {
  const tex = '\\cite{good,gone,Twin1}\n\\cite{twin2, case}';
  const bib = `@article{good, author={A, B and C, D}, title={Good one}, journal={J}, year=2020, volume=1}
@article{Twin1, author={A}, title={The very same paper title}, journal={J}, year={2021}, doi={10.1000/x}}
@article{twin2, author={A}, title={The Very Same {Paper} Title}, journal={J}, year={2021}, doi={https://doi.org/10.1000/X}}
@book{good, title={x}}
@article{Case, author={X, Y, Z, W}, title={Tom & Jerry in space}}
@misc{lonely, title={Nobody cites me}}
`;
  const docs = [{ path: 'main.tex', text: tex, masked: maskSource(tex) }];
  const r = checkBibliography(docs, [{ path: 'refs.bib', text: bib }]);
  const of = (kind: string) => r.issues.filter((i) => i.kind === kind);
  assert.deepEqual(of('missing').map((i) => [i.key, i.line]), [['gone', 1], ['case', 2]]);
  assert.match(of('missing')[1].message, /called Case/);
  assert.deepEqual(of('repeated').map((i) => i.line), [4]);
  assert.deepEqual(of('twice').map((i) => i.key), ['twin2']);
  assert.ok(of('fields').some((i) => i.key === 'Case' && /journal and year/.test(i.message)));
  assert.equal(of('format').filter((i) => i.key === 'Case').length, 2);
  assert.ok(of('unused').some((i) => i.key === 'lonely'));
  const cut = removeEntries(bib, of('unused').map((i) => i.entry!));
  assert.ok(!cut.includes('lonely') && cut.includes('@book{good'));
});

test('tables from a spreadsheet', () => {
  assert.deepEqual(parseCells('a\tb\n1\t"x ""y""\nz"\r\n2'), [['a', 'b'], ['1', 'x "y" z'], ['2', '']]);
  assert.deepEqual(parseCells('a;1,5\nb;2,5'), [['a', '1,5'], ['b', '2,5']]);
  assert.deepEqual(parseCells('6"\t"open'), [['6"', '"open']]);
  assert.equal(escapeCell('50% & x_1'), '50\\% \\& x\\_1');
  assert.equal(escapeCell('-3.5'), '$-$3.5');
  assert.deepEqual(guessColumns([['Name', 'V'], ['a', '1.2'], ['b', '-3']]), ['l', 'r']);
});

test('a table goes to LaTeX and comes back', () => {
  const model = { rows: [['A', 'B'], ['x', '1'], ['y', '2']], columns: ['l', 'p{3cm}'], headers: 1, rules: 'booktabs' as const };
  const tex = tableToLatex({ ...model, float: true, caption: 'C', label: 'tab:x' }, false);
  assert.ok(tex.includes('\\toprule') && tex.includes('\\label{tab:x}'));
  const found = tableAt(`before\n${tex}\nafter`, 20) as FoundTable;
  assert.deepEqual(found.model, model);
  assert.equal(tableAt('no table', 3), null);
  assert.match(tableAt('\\begin{tabular}{ll}\\multicolumn{2}{c}{x}\\\\\\end{tabular}', 10) as string, /multicolumn/);
  const grid = tableToLatex({ ...model, columns: ['c', 'c'], rules: 'grid' }, false);
  assert.equal((tableAt(grid, 5) as FoundTable).model.rules, 'grid');
});

test('words of the whole document, by section', () => {
  const files: Record<string, string> = {
    'main.tex': '\\documentclass{a}\\title{No no}\\begin{document}\\begin{abstract}one two\\end{abstract}\\section{Intro}\\input{b}\\section{End}six\\begin{thebibliography}{1}\\bibitem{a} Not counted\\end{thebibliography}\\end{document}',
    'b.tex': 'three four \\cite{x} $a$ % not this\n',
  };
  const w = countDocument('main.tex', (p) => files[p])!;
  assert.equal(w.abstract, 2);
  assert.deepEqual(w.sections.map((s) => [s.title, s.words]), [['Intro', 4], ['End', 2]]);
  assert.equal(w.text, 6);
  assert.equal(countDocument('none.tex', (p) => files[p]), null);
});

test('spelling skips commands, formulas and arguments that are not text', () => {
  const prose = (t: string) => {
    let out = '';
    let at = 0;
    for (const s of nonProse(t)) {
      out += `${t.slice(at, s.from)}|`;
      at = s.to;
    }
    return (out + t.slice(at)).replace(/\|+/g, '|');
  };
  assert.equal(prose('See \\cite{knuth} and \\textbf{bold words} $x_i$ end % note'), 'See | and |{bold words} | end |');
  assert.equal(prose('\\begin{equation}abc\\end{equation} text'), '| text');
  assert.equal(prose('the Schr\\"odinger equation'), 'the | equation');
  assert.equal(prose('\\documentclass{x}\n\\title{My paper}\\begin{document}Hi'), '|{My paper}|Hi');
  assert.equal(prose('\\textcolor{red}{warm} \\includegraphics[width=3cm]{fig}'), '|{warm} |');
});

test('text in a PDF page, over line breaks and ligatures', () => {
  const run = (str: string, y: number, eol = true) => ({ str, x: 0, y, w: str.length * 5, h: 10, eol });
  const g = layoutGlyphs([run('The eﬃcient transla-', 10), run('tion of Étude', 22)]);
  const text = ([a, b]: [number, number]) => g.slice(a, b + 1).map((x) => x.ch).join('');
  assert.deepEqual(findInGlyphs(g, 'Efficient').map(text), ['eﬃcient']);
  assert.deepEqual(findInGlyphs(g, 'translation of etude').map(text), ['transla-\ntion of Étude']);
  assert.deepEqual(findInGlyphs(g, '  '), []);
});

test('regressions: duplicate bib spans, unclosed table, escaped $, Turkish İ, large Myers diff, unbraced \\input', () => {
  // Duplicate spans in removeEntries must not double-delete surrounding entries
  const bib = '@article{a, title={A}}\n\n@article{b, title={B}}\n\n@article{c, title={C}}\n';
  const entryB = { from: bib.indexOf('@article{b'), to: bib.indexOf('@article{c') };
  const removed = removeEntries(bib, [entryB, { ...entryB }]);
  assert.ok(removed.includes('@article{a') && !removed.includes('@article{b') && removed.includes('@article{c'));

  // Unclosed tabular must return an error message instead of swallowing to EOF
  assert.match(tableAt('\\begin{tabular}{ll}\na & b \\\\\n', 10) as string, /missing \\end\{tabular\}/);

  // Escaped \$ must not open math mode in wordCount (otherwise words between \$ and \$ are swallowed)
  const files: Record<string, string> = {
    'main.tex': '\\documentclass{article}\\begin{document}\\section{Cost}It costs \\$50 for five apples and \\$10 more.\\end{document}',
  };
  const wc = countDocument('main.tex', (p) => files[p])!;
  assert.equal(wc.text, 10);

  // Turkish capital dotted İ must detect as Turkish
  assert.equal(detectLanguage('İstanbul iklimi ve bilimsel çalışmalar için örnek bir metin ve sonuçlar.'), 'tr');

  // Large word diff uses Myers O(ND) without collapsing everything into one del+ins
  const base = Array.from({ length: 600 }, (_, i) => `word${i}`).join(' ');
  const edited = base.replace('word300', 'CHANGED');
  const ops = diffWords(base, edited);
  assert.equal(ops.filter((o) => o.op !== 'eq').length, 2);
  assert.ok(ops.some((o) => o.op === 'eq' && o.text.includes('word0')));

  // Unbraced \input must not hang buildOutline in an infinite loop
  const outline = buildOutline('main.tex', (p) =>
    p === 'main.tex' ? '\\section{Start}\n\\input chapter1\n\\input\n\\section{End}\n' : p === 'chapter1.tex' ? '\\section{Middle}\n' : null,
  );
  assert.deepEqual(outline.map((h) => h.title), ['Start', 'Middle', 'End']);
});
