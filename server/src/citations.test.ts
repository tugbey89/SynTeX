import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { SourceText, citeLabel, citeNumbers, citePlaces, matchPdfs, pdfFolder, readable, type CitedWork, type SourcePdf } from '../../shared/citeCheck.ts';
import { documentFiles } from '../../shared/project.ts';

const tmp = mkdtempSync(join(tmpdir(), 'syntex-citations-'));
process.env.SYNTEX_SETTINGS = join(tmp, 'settings.json');
writeFileSync(process.env.SYNTEX_SETTINGS, JSON.stringify({ openaiApiKey: 'sk-test-000000000000000000000000', routes: { cite: { via: 'api', model: 'gpt-6.3-astra' } } }));
const { endpoints } = await import('./ai/llm.ts');
const { markSource } = await import('./ai/citeCheck.ts');
const { checkCitation, choosePdf, citationState, keepText, partsFor } = await import('./citations.ts');

const places = (tex: string) => citePlaces(documentFiles('main.tex', (p) => (p === 'main.tex' ? tex : null)));

test('the sentences that cite something, with their place in the source', () => {
  const tex = `\\title{Not \\cite{here}}
\\begin{document}
\\section{Intro}
Diamond conducts well, e.g. at 300~K. It reaches 2000~W\\,m$^{-1}$\\,K$^{-1}$~\\cite{a, b}, as Smith
% a comment \\cite{hidden}
et al. said~\\citep[p.~3]{c}. Nothing here.
Then this.\\cite{d} \\nocite{e} Next one, see Ref.~\\cite{f}!

\\begin{itemize}
\\item First \\cite{g}
\\item Second. Third \\cite{g}.
\\end{itemize}
\\end{document}
After \\cite{z}.`;
  const found = places(tex);
  assert.deepEqual(found.map((p) => p.keys), [['a', 'b', 'c'], ['d'], ['f'], ['g'], ['g']]);
  assert.equal(found[0].sentence, 'It reaches 2000~W\\,m$^{-1}$\\,K$^{-1}$~⟦a,b⟧, as Smith et al. said~⟦c⟧.');
  assert.equal(readable(found[0].sentence), 'It reaches 2000 W m⁻¹ K⁻¹, as Smith et al. said.');
  assert.equal(found[0].before, 'Diamond conducts well, e.g. at 300~K.');
  assert.equal(found[0].after.startsWith('Nothing here. Then this.⟦d⟧'), true);
  assert.equal(found[0].line, 4);
  assert.equal(tex.slice(found[1].from, found[1].to), 'Then this.\\cite{d}');
  assert.equal(found[3].sentence, 'First ⟦g⟧');
  assert.equal(found[4].sentence, 'Third ⟦g⟧.');
});

test('the source in question is told apart from the other citations', () => {
  assert.equal(markSource('A~⟦a,b⟧ and B ⟦ab⟧.', 'a'), 'A [THIS SOURCE] and B [other source].');
});

test('the folder of PDFs is found by its name, also when it is spelled a little differently', () => {
  assert.deepEqual(pdfFolder('main.tex', ['figures']), { path: 'pdf_of_references', exists: false });
  assert.deepEqual(pdfFolder('main.tex', ['figures', 'pdf_of_referances']), { path: 'pdf_of_referances', exists: true });
  assert.deepEqual(pdfFolder('paper/main.tex', ['paper', 'paper/PDFs of references', 'pdf_of_references']), { path: 'paper/PDFs of references', exists: true });
  assert.deepEqual(pdfFolder('paper/main.tex', ['paper']), { path: 'paper/pdf_of_references', exists: false });
});

const work = (key: string, title: string, more: Partial<CitedWork> = {}): CitedWork => ({ key, title, authors: '', year: '', doi: null, eprint: null, abstract: null, ...more });
const pdf = (path: string, ...head: string[]): SourcePdf => ({ path, size: 1, mtime: 1, head, chars: 5000, pages: 9 });

test('PDFs find their entries by title, DOI or arXiv number, and not by a mention', () => {
  const works = [
    work('fan', 'Neuroevolution machine learning potentials: Combining high accuracy with low cost'),
    work('wei', 'Thermal conductivity of isotopically modified single crystal diamond', { doi: '10.1103/PhysRevLett.70.3764' }),
    work('sim', 'Unified theory of thermal transport in crystals and glasses', { eprint: 'arXiv:1901.01964v1' }),
    work('none', 'Something else entirely about carbon nitrides'),
    work('scan', 'A paper chosen by hand'),
  ];
  const pdfs = [
    pdf('p/a.pdf', 'Journal header\nNeuroevolution machine learning poten-\ntials: Combining high accuracy with\nlow cost\nZheyong Fan', 'as in "Unified theory of thermal transport in crystals and glasses"'),
    pdf('p/b.pdf', 'Thermal conductivity …\nhttps://doi.org/10.1103/PhysRevLett.70.3764'),
    pdf('p/c.pdf', 'arXiv:1901.01964v1 [cond-mat]\nA different title'),
    pdf('p/d.pdf', ''),
  ];
  assert.deepEqual(Object.fromEntries(matchPdfs(works, pdfs, { scan: 'p/d.pdf' })), { scan: 'p/d.pdf', fan: 'p/a.pdf', wei: 'p/b.pdf', sim: 'p/c.pdf' });
  assert.equal(matchPdfs(works, pdfs, { fan: null }).has('fan'), false, 'the user said it is not there');

  // A preprint with a shorter title; another group's paper with a similar one isn't it
  const [stavrou] = [{ ...works[0], key: 'st', authors: 'E. Stavrou, S. Lobanov', doi: null, eprint: null, title: 'Synthesis of Ultra-incompressible sp3-Hybridized Carbon Nitride with 1:1 Stoichiometry' }];
  assert.equal(matchPdfs([stavrou], [pdf('p/s.pdf', 'Synthesis of ultra-incompressible sp3-hybridized carbon nitride\nElissaios Stavrou,1 Sergey Lobanov')]).get('st'), 'p/s.pdf');
  assert.equal(matchPdfs([stavrou], [pdf('p/l.pdf', 'Synthesis of ultra-incompressible sp3-hybridized carbon nitride\nDominique Laniel')]).size, 0);
});

test('the references have the numbers of the PDF', () => {
  const natbib = '\\bibcite{a}{{1}{2020}{{Li et~al.}}{{Li, Wu}}}\n\\bibcite{b}{{2}{}{{}}{{}}}\n';
  assert.deepEqual(citeNumbers('\\relax\n\\bibcite{a}{1}\n\\bibcite{b}{Li20}\n', ''), { a: '1', b: 'Li20' });
  assert.deepEqual(citeNumbers(natbib, '\\documentclass{elsarticle}'), { a: '1', b: '2' });
  assert.deepEqual(citeNumbers(natbib, '\\usepackage[numbers,sort&compress]{natbib}'), { a: '1', b: '2' });
  assert.equal(citeNumbers(natbib, '\\usepackage[round]{natbib}'), null, 'author and year');
  assert.deepEqual(citeNumbers('', '\\usepackage{natbib}'), {}, 'not compiled yet');
  const numbers = { a: '6', b: '8', c: '7', d: '2' };
  assert.equal(citeLabel(['a', 'b', 'c', 'd'], numbers), '[2, 6–8]');
  assert.equal(citeLabel(['a', 'new'], numbers), '[6, ?]');
  assert.equal(citeLabel(['new'], numbers), '');
  assert.equal(readable('It is hard~⟦a,c⟧, see Refs.~⟦d⟧.', (k) => citeLabel(k, numbers)), 'It is hard [6, 7], see Refs. [2].');
  assert.equal(readable('It is hard~⟦new⟧.', (k) => citeLabel(k, numbers)), 'It is hard.');
});

const PAGES = [
  'Isotope effects in diamond\nWe measure the thermal conduc-\ntivity of diamond single crystals at room temperature.',
  'The thermal conductivity is 3320 W/m K for the enriched crystal. It does not depend on the direction of the heat flow in the sample.\nReferences\n1. Another paper on thermal conductivity',
];

test('a quoted passage is found in the source as it stands there, or not at all', () => {
  const t = new SourceText(PAGES);
  assert.deepEqual(t.find('We measure the thermal conductivity of diamond single crystals'), { page: 1, text: 'We measure the thermal conductivity of diamond single crystals' });
  assert.equal(t.find('The thermal conductivity is 3320 W m⁻¹ K⁻¹ for the enriched crystal.')?.page, 2, 'the unit is written differently');
  assert.equal(t.find('The thermal conductivity is 4100 W/m K for the enriched crystal.'), null, 'another number');
  assert.equal(t.find('It does depend on the direction of the heat flow in the sample.'), null, 'the opposite');
  assert.equal(t.find(''), null);
});

test('of a long source the first page and the pages about the sentences are read', () => {
  const pages = ['Title page', ...Array.from({ length: 20 }, (_, i) => (i === 12 ? 'phonon scattering in nitrides '.repeat(10) : 'unrelated words here '.repeat(14)))];
  const { parts, partial } = partsFor(pages, ['Phonon scattering in nitrides ⟦a⟧'], 700);
  assert.deepEqual(parts.map((p) => p.page).filter((p) => p === 1 || p === 14), [1, 14]);
  assert.deepEqual(partial, { read: parts.length, pages: 21 });
  assert.equal(partsFor(PAGES, []).partial, undefined);
  assert.doesNotMatch(partsFor(PAGES, []).parts[1].text, /Another paper/);
});

// --- With a stand-in for the AI ---

let server: Server;
const prompts: string[] = [];
let answers: unknown[] = [];
before(async () => {
  server = createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    prompts.push((JSON.parse(body) as { input: string }).input);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ type: 'response.output_text.delta', delta: JSON.stringify({ places: answers.shift() }) })}\n\n`);
    res.end(`data: ${JSON.stringify({ type: 'response.completed' })}\n\n`);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  endpoints.openai = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  server.closeAllConnections();
  server.close();
  await rm(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test('a source is checked against its PDF; evidence that is not in it is looked for again, and else the verdict goes', async () => {
  const dir = join(tmp, 'paper');
  mkdirSync(join(dir, 'pdf_of_references'), { recursive: true });
  const path = 'pdf_of_references/wei.pdf';
  writeFileSync(join(dir, path), '%PDF-1.4');
  const st = statSync(join(dir, path));
  const file = { path, size: st.size, mtime: Math.round(st.mtimeMs) };
  const state = () => citationState(dir, 'main.tex', [file], ['pdf_of_references']);
  assert.equal((await state()).pdfs[0].head, null, 'not read yet');
  const w = work('wei', 'Isotope effects in diamond', { abstract: 'Short abstract.' });
  const sentences = ['It is 3320 ⟦wei⟧.', 'It is isotropic ⟦wei⟧.', 'It is blue ⟦wei⟧.'].map((sentence) => ({ sentence, before: '', after: '' }));
  await assert.rejects(checkCitation(dir, { work: w, places: sentences, pdf: path }), /read yet/);

  await assert.rejects(keepText(dir, { ...file, size: 1, pages: PAGES }), /changed/);
  await assert.rejects(keepText(dir, { ...file, path: '../x.pdf', pages: PAGES }), /PDF of the project/);
  const filler = 'Filler sentence about the experiment and its many details. '.repeat(40);
  await keepText(dir, { ...file, pages: [PAGES[0], `${PAGES[1].split('\nReferences')[0]}\n${filler}`] });
  assert.equal((await state()).pdfs[0].pages, 2);
  assert.equal(matchPdfs([w], (await state()).pdfs).get('wei'), path);

  answers = [
    [
      { place: 2, purpose: 'direction', reason: 'r2', quote: 'The conductivity is the same along every axis of the crystal lattice.', verdict: 'supports' },
      { place: 1, purpose: 'value', reason: 'r1', quote: 'conductivity is 3320 W/m K for the enriched crystal', verdict: 'supports' },
      { place: 3, purpose: 'colour', reason: 'r3', quote: 'The crystals look blue to the eye in daylight.', verdict: 'supports' },
    ],
    [
      { place: 1, line: 2, reason: 'says so', verdict: 'supports' },
      { place: 2, line: -1, reason: 'no colour given', verdict: 'supports' },
    ],
  ];
  const r = await checkCitation(dir, { work: w, places: sentences, pdf: path });
  assert.equal(r?.basis, 'pdf');
  assert.deepEqual(r.places.map((p) => [p.verdict, p.page]), [['supports', 2], ['supports', 2], ['not-found', null]]);
  assert.equal(r.places[1].quote, 'It does not depend on the direction of the heat flow in the sample.');
  assert.equal(r.places[2].quote, '');
  assert.match(prompts[0], /It is 3320 \[THIS SOURCE\]\./);
  assert.match(prompts[0], /\[page 2\]/);
  assert.deepEqual((await state()).results.wei, r, 'kept for the next time');

  answers = [[{ place: 1, purpose: 'value', reason: 'again', quote: 'conductivity is 3320 W/m K for the enriched crystal', verdict: 'partly' }]];
  const second = await checkCitation(dir, { work: w, places: sentences.slice(0, 1), pdf: path });
  assert.deepEqual(second?.places.map((p) => p.verdict), ['partly', 'supports', 'not-found'], 'the others keep their results');

  // Without the PDF: its abstract
  answers = [[{ place: 1, purpose: 'value', reason: 'silent', quote: '', verdict: 'not-found' }]];
  const a = await checkCitation(dir, { work: w, places: sentences.slice(0, 1), pdf: null });
  assert.deepEqual([a?.basis, a?.pdf, a?.places[0].verdict], ['abstract', null, 'not-found']);
  // Neither
  assert.equal(await checkCitation(dir, { work: work('x', 'Short'), places: sentences.slice(0, 1), pdf: null }), null);

  await choosePdf(dir, 'wei', null);
  assert.deepEqual((await state()).chosen, { wei: null });
  await choosePdf(dir, 'wei', undefined);
  assert.deepEqual((await state()).chosen, {});
  await assert.rejects(choosePdf(dir, 'wei', '.syntex/a.pdf'), /PDF of the project/);
  assert.ok(JSON.parse(readFileSync(join(dir, '.syntex', 'citations.json'), 'utf8')).results.wei);
});
