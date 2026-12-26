import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { locateBib, parseBib, setFields } from '../../shared/bibtex.ts';
import { addCite, citePlaces, renameKey, replaceCite, sentencePlaces } from '../../shared/citeCheck.ts';
import { maskSource } from '../../shared/latexText.ts';
import { compare, sameJournal, sameTitle, type BibWork } from './bibOnline.ts';
import { arxivEntries, arxivId, isPublicUrl } from './literature.ts';

const tmp = mkdtempSync(join(tmpdir(), 'syntex-tools-'));
process.env.SYNTEX_SETTINGS = join(tmp, 'settings.json');
const route = { via: 'api', model: 'gpt-6.3-astra' };
writeFileSync(process.env.SYNTEX_SETTINGS, JSON.stringify({ openaiApiKey: 'sk-test-000000000000000000000000', routes: { cite: route, review: route } }));
const { endpoints } = await import('./ai/llm.ts');
const { checkNumbers, locate } = await import('./numbers.ts');
const { checkClaims, citationState, markFine } = await import('./citations.ts');
const { draftReplies, letterTex, paperChanges, replyTex, splitComments, units } = await import('./response.ts');

/** Answers of the pretend AI, in turn, and what it was asked */
const answers: unknown[] = [];
const asked: string[] = [];
let server: Server;
const original = { ...endpoints };
before(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      asked.push(body);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(`data: ${JSON.stringify({ type: 'response.output_text.delta', delta: JSON.stringify(answers.shift()) })}\n\ndata: ${JSON.stringify({ type: 'response.completed', response: { status: 'completed' } })}\n\n`);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  for (const k of Object.keys(endpoints) as (keyof typeof endpoints)[]) (endpoints as Record<string, string>)[k] = base;
});
after(async () => {
  Object.assign(endpoints, original);
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  await rm(tmp, { recursive: true, force: true });
});

const doc = (text: string, path = 'main.tex') => ({ path, text, masked: maskSource(text) });

test('a citation is replaced, joined or added only in its own sentence', () => {
  const tex = '\\begin{document}\nA is so~\\citep{old, b}. B is too~\\citep{old}. C has none.\n\\end{document}';
  const d = doc(tex);
  const [first, , third] = sentencePlaces([d]);
  assert.deepEqual(citePlaces([d]).length, 2);
  assert.equal(replaceCite(tex, d.masked, first, 'old', 'new'), tex.replace('{old, b}', '{new, b}'));
  assert.equal(replaceCite(tex, d.masked, first, 'old', 'new', true), tex.replace('{old, b}', '{old,new, b}'));
  assert.equal(third.sentence, 'C has none.');
  assert.equal(addCite(tex, d.masked, third, 'new'), tex.replace('C has none.', 'C has none~\\citep{new}.'));
  assert.equal(renameKey('A~⟦a,ab⟧.', 'a', 'x'), 'A~⟦x,ab⟧.');
});

test('every sentence of the text is found, but not formulas and tables', () => {
  const found = sentencePlaces([doc('\\begin{document}\n\\section{One}\nFirst here. Second \\cite{a}.\n\\begin{equation}\nabc = def\n\\end{equation}\nThird here.\n\\begin{tabular}{l}\nCell text\n\\end{tabular}\n\\end{document}')]);
  assert.deepEqual(found.map((p) => p.sentence), ['First here.', 'Second ⟦a⟧.', 'Third here.']);
});

test('statements without a source: numbers point to sentences, cited ones never count', async () => {
  answers.push({ claims: [{ sentence: 2, reason: 'A value.' }, { sentence: 1, reason: 'x' }, { sentence: 9, reason: 'x' }, { sentence: 2, reason: 'again' }] });
  const r = await checkClaims(tmp, { main: 'main.tex', sentences: ['Known ⟦a⟧.', 'It is 5 K.'] });
  assert.deepEqual(r.items, [{ sentence: 'It is 5 K.', reason: 'A value.' }]);
  assert.match(asked.at(-1)!, /Known \[cited\]/);
  await markFine(tmp, 'It is 5 K.', true);
  const s = await citationState(tmp, 'main.tex', [], []);
  assert.deepEqual([s.claims?.items.length, s.fine], [1, ['It is 5 K.']]);
  await markFine(tmp, 'It is 5 K.', false);
  assert.deepEqual((await citationState(tmp, 'main.tex', [], [])).fine, []);
});

test('numbers: only passages that stand in the text count, and each issue is checked again', async () => {
  const tex = 'preamble 5 K\n\\begin{document}\nAbstract: it falls by 8.5\\% at\n300~K.\n\nResults: it falls by 5.5\\% at 300~K.\n\\end{document}\n';
  writeFileSync(join(tmp, 'main.tex'), tex);
  const place = (line: number, quote: string, value: string) => ({ line, quote, value });
  answers.push({
    issues: [
      { quantity: 'fall', reason: 'r', places: [place(2, 'falls by 8.5\\% at 300~K', '8.5%'), place(4, 'falls by 5.5\\% at', '5.5%')] },
      { quantity: 'made up', reason: 'r', places: [place(2, 'falls by 8.5\\%', '8.5%'), place(4, 'not in the text', '1')] },
      { quantity: 'same', reason: 'r', places: [place(2, 'Abstract:', '1'), place(4, 'Results:', '2')] },
    ],
  });
  answers.push({ issues: [{ issue: 1, verdict: 'conflict', reason: '8.5 against 5.5.' }, { issue: 2, verdict: 'fine', reason: '' }] });
  const found = await checkNumbers(tmp, ['main.tex'], ['main.tex']);
  assert.equal(found.length, 1);
  assert.deepEqual(found[0].places.map((p) => [p.line, tex.slice(p.from, p.to)]), [[3, 'falls by 8.5\\% at\n300~K'], [6, 'falls by 5.5\\% at']]);
  assert.equal(asked.at(-2)!.includes('preamble'), false);
  assert.deepEqual(locate('a b a  b', 'a b', 5), { from: 4, to: 8 });
});

test('addresses from the internet: only public ones are fetched', () => {
  const ok = ['https://arxiv.org/pdf/1901.01964', 'http://www.osti.gov/x.pdf'];
  const bad = ['http://localhost/a', 'http://127.0.0.1/a', 'http://[::1]/a', 'http://2130706433/a', 'http://printer/a', 'http://nas.local/a', 'http://a.org:8080/', 'http://u:p@a.org/', 'file:///etc/passwd', 'x'];
  assert.deepEqual([...ok, ...bad].filter(isPublicUrl), ok);
  assert.deepEqual(['arXiv:1901.01964v2', 'https://arxiv.org/abs/cond-mat/0101234', '10.1103/x', null].map(arxivId), ['1901.01964', 'cond-mat/0101234', null, null]);
  assert.deepEqual(arxivEntries('<title>q</title><entry><id>http://arxiv.org/abs/1901.01964v1</id><title>A &amp;\n B</title></entry>'), [{ id: '1901.01964', title: 'A & B' }]);
});

test('a reference compared with what its publisher registered', () => {
  const e: BibWork = { type: 'article', doi: '10.1/x', eprint: '', title: 'Heat in {{C}}{\\textsubscript{3}}{{N}}{\\textsubscript{4}} at high pressure', author: 'Le Goff, Ann and B, C', year: '2020', journal: 'Phys. Rev. B', volume: '79', pages: '224305' };
  const r = { DOI: '10.1/x', title: ['Heat in C<sub>3</sub>N<sub>4</sub> at high pressure'], author: [{ family: 'Le Goff' }], volume: '79', 'article-number': '224305', published: { 'date-parts': [[2019, 12]] }, 'published-print': { 'date-parts': [[2020, 1]] }, 'container-title': ['Physical Review B'] };
  assert.deepEqual(compare(e, r), []);
  const wrong = compare({ ...e, year: '2018', volume: '78', pages: '11--20', journal: 'Nature' }, r);
  assert.deepEqual(wrong.map((i) => i.fields), [{ year: '2020' }, { volume: '79' }, { pages: '224305' }, { journal: 'Physical Review B' }]);
  assert.deepEqual(compare({ ...e, title: 'Something else entirely about cats' }, r).map((i) => i.kind), ['doi']);
  assert.equal(sameTitle('Anomalously low conductivity in {S} i 3 {N} 4', 'Anomalously low conductivity in Si3N4'), true);
  assert.deepEqual(['J. Appl. Phys.', 'PRB', 'npj Comput Mater', 'Science'].map((j, i) => sameJournal(j, [['Journal of Applied Physics', 'Physical Review B', 'npj Computational Materials', 'Nature'][i]])), [true, true, true, false]);
});

test('fields of an entry are set without touching the rest', () => {
  const bib = '@article{a,\n  title = {On year = 1, {B}},\n  year = 2018,\n  volume = "7"\n}\n';
  const [e] = locateBib(bib);
  const out = setFields(bib.slice(e.from, e.to), { year: '2020', volume: '8', doi: '10.1/x' });
  assert.equal(out, '@article{a,\n  doi = {10.1/x},\n  title = {On year = 1, {B}},\n  year = {2020},\n  volume = {8}\n}');
  assert.equal(parseBib(out)[0].fields.title.value, 'On year = 1, {B}');
});

test('the referees’ letter is split into its own words', async () => {
  const text = 'Dear all,\r\n\r\nReviewer 1:\r\n1. Good work. Please check κ.\r\nIt matters.\r\n2. Cite more.\r\nBye';
  assert.equal(units(text).length, 7);
  answers.push({ comments: [{ reviewer: 'Reviewer 1', first: 6, last: 6 }, { reviewer: 'Reviewer 1', first: 3, last: 5 }, { reviewer: 'x', first: 5, last: 5 }] });
  const items = await splitComments(text);
  assert.deepEqual(items.map((i) => i.comment), ['1. Good work. Please check κ.\r\nIt matters.', '2. Cite more.']);
});

test('what changed is found, linked to replies and printed in the letter', async () => {
  const start = '\\documentclass{article}\n\\newcommand{\\kap}{\\kappa}\n\\begin{document}\n';
  writeFileSync(join(tmp, 'old.tex'), `${start}\\section{Results}\nSame.\n\nMoved.\n\nIt is low. It is 5 K.\n\\end{document}`);
  writeFileSync(join(tmp, 'new.tex'), `${start}\\section{Results}\nSame. % note\n\nIt is low. It is $\\kap=6$~K~\\cite{a}, 50\\%.\n\nMoved.\n\\end{document}`);
  const changes = await paperChanges(tmp, 'new.tex', ['old.tex', 'new.tex'], { file: 'old.tex' });
  assert.deepEqual(changes.map((c) => [c.line, c.section, c.old]), [[7, 'Results', 'It is low. It is 5 K.']]);

  answers.push({ replies: [{ comment: 1, changes: [1, 7], done: 'yes', reply: 'We corrected $\\kappa$ by 5% & [AUTHORS: say why].', todo: '' }] });
  const comment = { id: 'c1', reviewer: 'Reviewer 1', comment: 'Check κ_L “now”.' };
  const [reply] = await draftReplies(tmp, { main: 'new.tex', comments: [comment], changes }, ['new.tex']);
  assert.deepEqual(reply.changes, [changes[0].id]);

  const tex = letterTex([{ ...comment, ...reply }], changes, { title: 'T', preamble: '', numbers: { a: '3' }, refs: new Map() }, false);
  assert.match(tex, /Check \$\\kappa\$\\_L ``now''\./);
  assert.match(tex, /It is \$\\kap=6\$~K~\[3\], 50\\%\./);
  assert.equal(tex.includes('It is low.'), false);
  assert.equal(replyTex('5% of $a_1$ [AUTHORS: x_y]'), '5\\% of $a_1$ \\textcolor{red}{[AUTHORS: x\\_y]}');
  // Characters the letter's font lacks
  assert.equal(replyTex('∂T/∂x, ℏω, r′, \u{1d705}\u2009=\u20095'), "$\\partial$T/$\\partial$x, $\\hbar$$\\omega$, r$'$, $\\kappa$\\,=\\,5");
  assert.equal(replyTex('As in [b, a] and [c].', { a: '3', b: '1' }), 'As in [1, 3] and [c].');
  assert.equal(readFileSync(join(tmp, 'new.tex'), 'utf8').includes('note'), true);
});
