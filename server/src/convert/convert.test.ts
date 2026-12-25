import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JOURNALS, type CheckContext } from './journals.ts';
import { elsevierRunningAuthor } from './look.ts';
import { wordStats } from './latex.ts';
import { parseDraft } from './parse.ts';
import * as skeleton from './skeleton.ts';

const wrap = (pre: string, body: string) => `\\documentclass{article}\n${pre}\n\\begin{document}\n${body}\n\\end{document}\n`;

test('Empty main file: every journal gives a skeleton of headings, without text', () => {
  const { isBlank, skeletonDraft } = skeleton;
  assert.ok(isBlank(''));
  assert.ok(isBlank(' \n\t\r\n'));
  assert.ok(!isBlank('% a comment'));

  for (const j of JOURNALS) {
    for (const journalLook of j.options.includes('journalLook') ? [false, true] : [false]) {
      const id = `${j.id}${journalLook ? ' (look)' : ''}`;
      const { tex } = j.render(skeletonDraft(j), { journalLook });
      assert.match(tex, /\\documentclass/, id);
      assert.match(tex, /Title/, id);
      assert.match(tex, /First Author/, id);
      assert.match(tex, /\\begin\{abstract\}/, id);
      assert.match(tex, /\\bibliography\{references\}/, id);
      assert.match(tex, /\\section\*?\{(Results|Results and Discussion)\}/, id);
      assert.match(tex, /\\section\*?\{Conclusions\}/, id);

      // From the first skeleton entry to the reference list: only headings and comments, no text
      const first = (j.skeleton ?? [])[0] ?? '\\section{Introduction}';
      const start = tex.indexOf(first);
      assert.ok(start > tex.indexOf('\\begin{document}'), id);
      const text = tex
        .slice(start, tex.search(/\\bibliography(style)?\{/))
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith('%') && !/^\\section\*?\{[^}]*\}$/.test(l) && !/^\\(begin|end)\{[^}]*\}$/.test(l));
      assert.deepEqual(text, [], id);
    }
  }

  // Each journal's own order: ACS Nano's unheaded introduction and Methods at the end, the
  // experimental part before the results at ACS AMI, AIP's statement sections, RSC's placeholders
  const tex = (id: string) => {
    const j = JOURNALS.find((x) => x.id === id)!;
    return j.render(skeletonDraft(j), {}).tex;
  };
  const headings = (t: string) => [...t.matchAll(/^\\section\*?\{([^}]*)\}/gm)].map((m) => m[1]);
  assert.deepEqual(headings(tex('draft')), ['Introduction', 'Methods', 'Results', 'Discussion', 'Conclusions', 'Acknowledgments']);
  assert.deepEqual(headings(tex('acs-nano')), ['Results and Discussion', 'Conclusions', 'Methods']);
  assert.match(tex('acs-nano'), /% \[SynTeX\] Introduction: ACS Nano starts the text without a heading/);
  assert.deepEqual(headings(tex('acs-ami')), ['Introduction', 'Experimental Section', 'Results and Discussion', 'Conclusions']);
  assert.deepEqual(headings(tex('jpcl')), ['Results and Discussion', 'Conclusions', 'Experimental Methods']);
  assert.ok(headings(tex('apl')).includes('Author Declarations') && headings(tex('apl')).includes('Data Availability'));
  assert.ok(headings(tex('prb')).includes('Data Availability'));
  assert.ok(headings(tex('nanoscale')).includes('Conflicts of interest'));
  assert.ok(headings(tex('carbon')).includes('Declaration of competing interest'));
  // Nano Letters' "remove headings" option still applies
  const nl = JOURNALS.find((x) => x.id === 'nano-letters')!;
  assert.match(nl.render(skeletonDraft(nl), { removeHeadings: true }).tex, /% \[SynTeX\] Section heading removed: \\section\{Results and Discussion\}/);
  // A .bib file the project already has is used instead of references.bib
  assert.match(nl.render(skeletonDraft(nl, ['refs']), {}).tex, /\\bibliography\{refs\}/);
});

test('A main file with text but no document environment still stops with the old error', () => {
  assert.throws(() => parseDraft('Some notes, no LaTeX yet.'), /No \\begin\{document\}/);
});

test('authblk authors and affiliations', () => {
  const d = parseDraft(
    wrap(
      String.raw`\usepackage{authblk}
\title{T}
\author[1,2]{Ayşe Yılmaz\thanks{Sorumlu yazar: \texttt{ayse@uni.edu}}}
\author[2]{Bob Lee}
\affil[1]{Uni A}
\affil[2]{Uni B}`,
      String.raw`\maketitle
\begin{abstract}Özet.\end{abstract}
\noindent\textbf{Keywords:} a; b; c
\section{Intro} x`,
    ),
  );
  assert.equal(d.title, 'T');
  assert.deepEqual(d.affiliations, ['Uni A', 'Uni B']);
  assert.deepEqual(d.authors.map((a) => [a.name, a.affiliations, a.email ?? null]), [
    ['Ayşe Yılmaz', [0, 1], 'ayse@uni.edu'],
    ['Bob Lee', [1], null],
  ]);
  assert.deepEqual(d.keywords, ['a', 'b', 'c']);
  assert.equal(d.abstract, 'Özet.');
  assert.match(d.body, /^\\section\{Intro\} x$/);
});

test('REVTeX grouping: an affiliation applies to all preceding authors without one', () => {
  const d = parseDraft(
    String.raw`\documentclass{revtex4-2}
\begin{document}
\title{T}
\author{A}\email{a@x.org}\affiliation{U1}\affiliation{U2}
\author{B}\author{C}\affiliation{U3}
\begin{abstract}x\end{abstract}
\maketitle
\section{I} y
\begin{acknowledgments}Teşekkürler.\end{acknowledgments}
\bibliography{refs}
\end{document}`,
  );
  assert.deepEqual(d.authors.map((a) => a.affiliations), [[0, 1], [2], [2]]);
  assert.equal(d.authors[0].corresponding, true);
  assert.equal(d.acknowledgments, 'Teşekkürler.');
  assert.deepEqual(d.bibFiles, ['refs']);
});

test('standard article \\thanks structure', () => {
  const d = parseDraft(
    wrap(String.raw`\title{T}\author{Jane Doe\thanks{Dept. of Physics, Uni. \texttt{jane@uni.edu}} \and John Roe\thanks{Lab X.}}`, String.raw`\maketitle\section{A} b`),
  );
  assert.deepEqual(d.authors.map((a) => a.name), ['Jane Doe', 'John Roe']);
  assert.deepEqual(d.affiliations, ['Dept. of Physics, Uni', 'Lab X']);
  assert.equal(d.authors[0].email, 'jane@uni.edu');
});

test('word count: equations and figure captions are counted separately', () => {
  const s = wordStats(String.raw`One two three \cite{x}.
\begin{equation} a = b \\ c = d \end{equation}
\begin{figure}\includegraphics{f.png}\caption{Four five.}\end{figure}`);
  assert.equal(s.text, 3);
  assert.equal(s.captions, 2);
  assert.equal(s.displayRows, 2);
  assert.equal(s.figures, 1);
});

test('ACS Nano: introduction heading is removed, keywords become lowercase', () => {
  const d = parseDraft(
    wrap(String.raw`\title{T}\author{A\thanks{U. \texttt{a@b.cd}}}`, String.raw`\maketitle
\begin{abstract}x\end{abstract}
\noindent\textbf{Keywords:} Graphene; MoS$_2$; DFT
\section{Introduction}\label{sec:intro}
Text.
\section{Methods} M.`),
  );
  const { tex } = JOURNALS.find((j) => j.id === 'acs-nano')!.render(d, {});
  assert.match(tex, /\\documentclass\[journal=ancac3,manuscript=article\]\{achemso\}/);
  assert.match(tex, /\\keywords\{graphene, MoS\$_2\$, DFT\}/);
  assert.doesNotMatch(tex, /\\section\{Introduction\}/);
  assert.match(tex, /\\section\{Methods\}/);
});

test('ACS (achemso): a draft that cites nothing yet still gets a reference list it can typeset', () => {
  const draft = (text: string) =>
    parseDraft(wrap(String.raw`\title{T}\author{A\thanks{U. \texttt{a@b.cd}}}`, String.raw`\maketitle
\begin{abstract}x\end{abstract}
\section{Results} ${text}
\bibliographystyle{plainnat}
\bibliography{refs}`));
  const guard = /\\providecommand\*\{\\@mcitecorrectmaxwidthsubitem\}\{0\}/;
  for (const id of ['acs-nano', 'nano-letters', 'jpcl', 'jpcc', 'acs-ami', 'chem-mater']) {
    const render = JOURNALS.find((j) => j.id === id)!.render;
    const tex = render(draft('No citations yet.'), {}).tex;
    assert.match(tex, guard, id);
    // In the preamble, before \begin{document}
    assert.ok(tex.search(guard) < tex.indexOf('\\begin{document}'), id);
    assert.match(tex, /\\bibliography\{refs\}/, id);
    assert.doesNotMatch(render(draft('Shown before~\\cite{k}.'), {}).tex, guard, id);
    assert.doesNotMatch(render(draft('All of them.\\nocite{*}'), {}).tex, guard, id);
  }
  // Without a .bib bibliography there is no reference list to guard
  const noBib = parseDraft(wrap(String.raw`\title{T}\author{A}`, String.raw`\maketitle\section{Results} x`));
  assert.doesNotMatch(JOURNALS.find((j) => j.id === 'acs-nano')!.render(noBib, {}).tex, guard);
});

test('new journals: classes, statement placeholders, heading removal and checks', async () => {
  const d = parseDraft(
    wrap(
      String.raw`\usepackage{authblk}
\title{T}
\author[1]{Ann\thanks{\texttt{ann@uni.edu}}}
\affil[1]{Uni A, Ankara, Turkey}`,
      String.raw`\maketitle
\begin{abstract}Short abstract.\end{abstract}
\noindent\textbf{Keywords:} a; b
\section{Introduction} x~\cite{k}
\section{Results} y
\section{Experimental Methods} z
\bibliography{refs}`,
    ),
  );
  const get = (id: string) => JOURNALS.find((j) => j.id === id)!;
  assert.match(get('prl').render(d, {}).tex, /\\documentclass\[aps,prl,/);
  assert.match(get('apl').render(d, {}).tex, /\\documentclass\[aip,apl,/);
  assert.match(get('apr').render(d, {}).tex, /\\documentclass\[aip,jap,/);
  for (const [id, code] of [['jpcl', 'jpclcd'], ['jpcc', 'jpccck'], ['acs-ami', 'aamick'], ['chem-mater', 'cmatex']]) {
    assert.match(get(id).render(d, {}).tex, new RegExp(`journal=${code}`));
  }

  // JPC Letters: headings become comments, but "Experimental Methods" stays
  const jpcl = get('jpcl').render(d, { removeHeadings: true }).tex;
  assert.match(jpcl, /% \[SynTeX\] Section heading removed: \\section\{Results\}/);
  assert.match(jpcl, /^\\section\{Experimental Methods\}/m);

  // RSC: required statements get visible placeholders; rsc.bst with superscript numbers
  const rsc = get('nanoscale').render(d, {}).tex;
  assert.match(rsc, /\\section\*\{Conflicts of interest\}/);
  assert.match(rsc, /\\section\*\{Data availability\}/);
  assert.match(rsc, /\\usepackage\[numbers,super,sort&compress\]\{natbib\}/);
  assert.match(rsc, /\\bibliographystyle\{rsc\}/);

  // Carbon: elsarticle front matter, commas in affiliations kept, keywords with \sep
  const carbon = get('carbon').render(d, {}).tex;
  assert.match(carbon, /\\documentclass\[preprint,12pt\]\{elsarticle\}/);
  assert.match(carbon, /\\address\[1\]\{Uni A, Ankara, Turkey\}/);
  assert.match(carbon, /\\begin\{keyword\}\na \\sep b\n\\end\{keyword\}/);
  assert.match(carbon, /\\author\[1\]\{Ann\\corref\{cor1\}\}\n\\ead\{ann@uni\.edu\}/);

  // Checks: APL counts words against 3000 and asks for Author Declarations
  const { wordStats: ws } = await import('./latex.ts');
  const ctx: CheckContext = {
    draft: d,
    stats: { ...ws(d.body), text: 3200 },
    abstractWords: 2,
    bib: [{ key: 'k', type: 'article', fields: { title: { value: 'X', bare: false } } }],
    citeKeys: ['k'],
    headings: ['Introduction', 'Results', 'Experimental Methods'],
    introWords: 1,
    options: {},
  };
  const apl = get('apl').check(ctx);
  assert.ok(apl.some((c) => c.level === 'error' && /APL limit 3000/.test(c.message)));
  assert.ok(apl.some((c) => c.level === 'warning' && /Author Declarations/.test(c.message)));
  const cm = get('chem-mater').check(ctx);
  assert.ok(cm.some((c) => c.level === 'warning' && /before the Results/.test(c.message)));

  const { outputName } = await import('./index.ts');
  assert.equal(outputName('paper-prb-letter', get('carbon')), 'paper-carbon');
  assert.equal(outputName('paper-jpcl', get('pccp')), 'paper-pccp');
});

test('Times font option: one font block, clashing packages dropped, output parses back cleanly', () => {
  const d = parseDraft(
    wrap(String.raw`\usepackage{amsmath,amssymb}\usepackage{mathptmx}\usepackage{graphicx}\title{T}\author{A}`, String.raw`\maketitle
\begin{abstract}x\end{abstract}
\section{Intro} $\mathbb{R}$`),
  );
  for (const j of JOURNALS) {
    const plain = j.render(d, {});
    assert.doesNotMatch(plain.tex, /texgyretermes|newtxmath/, j.id);
    const { tex, notes } = j.render(d, { timesFont: true });
    assert.match(tex, /\\setmainfont\{texgyretermes\}/, j.id);
    assert.match(tex, /\\usepackage\{newtxtext,newtxmath\}/, j.id);
    assert.doesNotMatch(tex, /\\usepackage\{(amssymb|mathptmx)\}/, j.id);
    assert.ok(notes.some((n) => /removed \\usepackage\{amssymb\}, \\usepackage\{mathptmx\}/.test(n)), j.id);

    // Converting the result again must not carry font commands into the preamble
    const again = parseDraft(tex);
    assert.ok(!again.packages.some((p) => /newtx|fontspec/.test(p.name)), j.id);
    assert.doesNotMatch(again.extraPreamble, /setmainfont|DeclareSymbolFont/, j.id);
  }
});

test('Journal look: masthead block for every journal, output parses back to the same draft', async () => {
  const d = parseDraft(
    wrap(
      String.raw`\usepackage{graphicx}\usepackage{hyperref}\usepackage[numbers]{natbib}\usepackage{authblk}
\title{T}
\author[1]{Ayşe Yılmaz\thanks{\texttt{ayse@uni.edu}}}
\author[1,2]{Bob Lee}
\affil[1]{Uni A}
\affil[2]{Uni B}`,
      String.raw`\maketitle
\begin{abstract}Özet.\end{abstract}
\noindent\textbf{Keywords:} a; b
\section{Intro} x
\begin{figure}\includegraphics[width=0.9\textwidth]{f}\caption{c}\end{figure}
\section*{Supporting Information}
More.
\bibliographystyle{plainnat}
\bibliography{refs}`,
    ),
  );
  assert.equal(d.supportingInfo, 'More.', 'the bibliography style is not part of the last section');
  const looks = JOURNALS.filter((j) => j.options.includes('journalLook'));
  assert.equal(looks.length, JOURNALS.length - 1, 'every journal but the general draft');
  for (const j of looks) {
    const { tex, notes } = j.render(d, { journalLook: true });
    assert.match(tex, /% \[SynTeX\] journal look: begin[\s\S]*% \[SynTeX\] journal look: end/, j.id);
    assert.match(tex, /\\setmainfont\{texgyretermes\}/, `${j.id}: the look implies the Times font`);
    assert.ok((tex.match(/^\\bibliographystyle\{/gm)?.length ?? 0) <= 1, j.id);
    assert.ok(notes.some((n) => /Journal look/.test(n)), j.id);
    if (j.publisher !== 'Elsevier') assert.match(tex, /width=0\.9\\columnwidth/, j.id);

    const back = parseDraft(tex);
    assert.equal(back.title, 'T', j.id);
    assert.equal(back.abstract, 'Özet.', j.id);
    // (elsarticle's \corref isn't parsed back yet; that's independent of the look)
    assert.deepEqual(back.authors.map((a) => a.name.replace(/\\corref\{[^}]*\}/, '')), ['Ayşe Yılmaz', 'Bob Lee'], j.id);
    assert.doesNotMatch(back.extraPreamble, /SynLook|journal look|definecolor/, j.id);
    assert.ok(!back.packages.some((p) => ['titlesec', 'fancyhdr', 'etoolbox'].includes(p.name)), j.id);
  }
  const colour = (id: string) => j(id).render(d, { journalLook: true }).tex;
  const j = (id: string) => JOURNALS.find((x) => x.id === id)!;
  assert.match(colour('apr'), /\{HTML\}\{BA1B32\}[\s\S]*pubs\.aip\.org\/aip\/are/);
  assert.match(colour('jpcc'), /\{HTML\}\{2250A9\}[\s\S]*pubs\.acs\.org\/JPCC/);
  assert.match(colour('nanoscale'), /\{HTML\}\{8B9CB0\}[\s\S]*PAPER/);
  assert.match(colour('prb'), /PHYSICAL REVIEW B[\s\S]*revtex4-2|revtex4-2[\s\S]*PHYSICAL REVIEW B/);
  // Carbon: Charis SIL text, STIX Two math, 210 × 280 mm page, ARTICLE INFO beside the abstract, author in the running head
  const carbon = colour('carbon');
  assert.match(carbon, /\\setmainfont\{CharisSIL\}/);
  assert.match(carbon, /\\usepackage\[notext\]\{stix2\}/);
  assert.doesNotMatch(carbon, /newtxmath/);
  assert.match(carbon, /paperheight=280mm/);
  assert.match(carbon, /ARTICLE INFO[\s\S]*ABSTRACT/);
  assert.match(carbon, /\\fancyhead\[L\]\{\\scriptsize\\itshape A\. Yılmaz and B\. Lee\}/);
  assert.match(carbon, /www\.elsevier\.com\/locate\/carbon/);
  // Without the option nothing changes
  assert.doesNotMatch(j('jpcc').render(d, {}).tex, /journal look/);

  const { outputName } = await import('./index.ts');
  assert.equal(outputName('paper', j('jpcc'), true), 'paper-jpcc-look');
  assert.equal(outputName('paper-jpcc-look', j('prb')), 'paper-prb');
});

test('Body without headings before a closing statement section is kept, not taken for front matter', () => {
  const d = parseDraft(
    wrap(String.raw`\title{T}\author{A}`, String.raw`\maketitle
\begin{abstract}x\end{abstract}
First paragraph of the text.

% [SynTeX] Section heading removed: Methods
Second paragraph.
\section*{Data availability}
On request.`),
  );
  assert.match(d.body, /^First paragraph of the text\./);
  assert.match(d.body, /\\section\{Methods\}\nSecond paragraph\./, 'old-style removed heading restored as \\section');
  assert.match(d.body, /\\section\*\{Data availability\}/);
  assert.ok(d.notes.some((n) => /Restored 1 section heading/.test(n)));

  // An unheaded introduction before the first heading (ACS style) is body too
  const acs = parseDraft(wrap(String.raw`\title{T}\author{A}`, String.raw`\begin{abstract}x\end{abstract}
Intro text.
\section{Results} y`));
  assert.match(acs.body, /^Intro text\.\n\\section\{Results\} y$/);
});

test('Removed headings keep their level and come back when converting on', () => {
  const d = parseDraft(
    wrap(String.raw`\title{T}\author{A\thanks{\texttt{a@b.cd}}}`, String.raw`\maketitle
\begin{abstract}x\end{abstract}
\section{Intro}\label{s:i} a
\subsection{Detail} b
\section*{Acknowledgments} c`),
  );
  const nl = JOURNALS.find((j) => j.id === 'nano-letters')!.render(d, { removeHeadings: true }).tex;
  assert.match(nl, /% \[SynTeX\] Section heading removed: \\subsection\{Detail\}/);
  const back = parseDraft(nl);
  assert.match(back.body, /\\section\{Intro\}\\label\{s:i\}\na\n\\subsection\{Detail\}\nb/);
  const prb = JOURNALS.find((j) => j.id === 'prb')!.render(back, {}).tex;
  assert.match(prb, /\\section\{Intro\}[\s\S]*\\subsection\{Detail\}/);
});

test('General draft layout options', () => {
  const d = parseDraft(
    wrap(
      String.raw`\usepackage{graphicx}\usepackage[numbers]{natbib}\usepackage[a4paper,margin=3cm]{geometry}\usepackage{setspace}\doublespacing
\title{T}\author{A\thanks{\texttt{a@b.cd}}}`,
      String.raw`\maketitle
\begin{abstract}Abs.\end{abstract}
\noindent\textbf{Keywords:} k1; k2
\section{Intro} See \cite{x}.
\begin{figure}\includegraphics[width=\textwidth]{f}\end{figure}
\bibliographystyle{plainnat}
\bibliography{refs}`,
    ),
  );
  const draft = JOURNALS.find((j) => j.id === 'draft')!;
  const o = { columns: 'two', citeStyle: 'super', refOrder: 'citation', fontSize: 10, lineSpacing: 'onehalf', lineNumbers: true, paper: 'letter' } as const;
  const { tex } = draft.render(d, o);
  assert.match(tex, /\\documentclass\[10pt,twocolumn\]\{article\}/);
  assert.match(tex, /\\usepackage\[super,sort&compress\]\{natbib\}/);
  assert.match(tex, /\\usepackage\[letterpaper,margin=3cm\]\{geometry\}/, 'paper replaced, margins kept');
  assert.match(tex, /\\onehalfspacing/);
  assert.doesNotMatch(tex, /\\doublespacing/, 'the option replaces the draft\'s own spacing');
  assert.match(tex, /\\usepackage\[switch\]\{lineno\}\n\\linenumbers/);
  assert.match(tex, /\\bibliographystyle\{unsrtnat\}/);
  assert.match(tex, /width=\\columnwidth/);
  assert.match(tex, /\\begin\{abstract\}[\s\S]*\\maketitle/, 'two columns: abstract stored before \\maketitle');

  const back = parseDraft(tex);
  assert.equal(back.abstract, 'Abs.');
  assert.deepEqual(back.keywords, ['k1', 'k2']);
  assert.equal(back.extraPreamble, '', 'the layout block is regenerated, not carried over');
  assert.ok(!back.packages.some((p) => ['setspace', 'lineno'].includes(p.name)));
  assert.equal(draft.render(back, o).tex, tex, 'converting again gives the same file');

  // Back to one column, author–year
  const one = draft.render(back, { columns: 'one', citeStyle: 'authoryear', refOrder: 'citation' }).tex;
  assert.match(one, /\\documentclass\[11pt\]\{article\}/);
  assert.match(one, /\\usepackage\[authoryear,round\]\{natbib\}/);
  assert.match(one, /\\bibliographystyle\{plainnat\}/, 'author–year is always alphabetical');
  assert.match(one, /\\maketitle\s*\\begin\{abstract\}[\s\S]*\\textbf\{Keywords:\} k1; k2/);
  assert.doesNotMatch(one, /SynTeX\] layout/);
});

test('Elsevier running head: initials, particles kept with the surname, et al. from three authors', () => {
  assert.equal(elsevierRunningAuthor(['Raphaela F. dos Santos', 'B', 'C']), 'R.F. dos Santos et al.');
  assert.equal(elsevierRunningAuthor(['Jean-Pierre van der Berg']), 'J.-P. van der Berg');
  assert.equal(elsevierRunningAuthor(['Ayşe Yılmaz', 'Bob Lee']), 'A. Yılmaz and B. Lee');
  assert.equal(elsevierRunningAuthor(['Plato']), 'Plato');
  assert.equal(elsevierRunningAuthor(['G{\\"o}del Kurt']), 'G{\\"o}del Kurt', 'names with TeX accents are left whole');
  assert.equal(elsevierRunningAuthor([]), '');
});

test('elsarticle (Carbon) round-trip preserves authors, corresponding email, affiliations and keywords', () => {
  const d = parseDraft(
    wrap(
      String.raw`\usepackage{authblk}
\title{Carbon Fibers}
\author[1]{Ayşe Yılmaz\thanks{\texttt{ayse@uni.edu}}}
\author[1,2]{Bob Lee}
\affil[1]{Uni A, Ankara}
\affil[2]{Uni B, Izmir}`,
      String.raw`\maketitle
\begin{abstract}Carbon abstract.\end{abstract}
\noindent\textbf{Keywords:} graphene; carbon nanotubes
\section{Introduction} Hello world.
\bibliography{refs}`,
    ),
  );
  const carbon = JOURNALS.find((j) => j.id === 'carbon')!;
  const rendered = carbon.render(d, {}).tex;
  const back = parseDraft(rendered);
  assert.equal(back.title, 'Carbon Fibers');
  assert.equal(back.abstract, 'Carbon abstract.');
  assert.deepEqual(back.keywords, ['graphene', 'carbon nanotubes']);
  assert.deepEqual(back.affiliations, ['Uni A, Ankara', 'Uni B, Izmir']);
  assert.deepEqual(
    back.authors.map((a) => ({ name: a.name, aff: a.affiliations, email: a.email ?? null, corr: !!a.corresponding })),
    [
      { name: 'Ayşe Yılmaz', aff: [0], email: 'ayse@uni.edu', corr: true },
      { name: 'Bob Lee', aff: [0, 1], email: null, corr: false },
    ],
  );
});

test('nested braces in removed headings and amsmath options with timesFont', () => {
  const d = parseDraft(
    wrap(
      String.raw`\usepackage[fleqn]{amsmath}
\title{T}\author{A\thanks{\texttt{a@b.cd}}}`,
      String.raw`\maketitle
\begin{abstract}x\end{abstract}
\section{Study of \textbf{MoS$_2$} layers}
Body text.`,
    ),
  );
  const nl = JOURNALS.find((j) => j.id === 'nano-letters')!;
  const { tex } = nl.render(d, { removeHeadings: true, timesFont: true });
  assert.match(tex, /% \[SynTeX\] Section heading removed: \\section\{Study of \\textbf\{MoS\$_2\$\} layers\}/);
  assert.doesNotMatch(tex, /^layers\}$/m);
  assert.match(tex, /\\PassOptionsToPackage\{fleqn\}\{amsmath\}/);
});
