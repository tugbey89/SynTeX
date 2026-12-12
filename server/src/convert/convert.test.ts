import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JOURNALS } from './journals.ts';
import { wordStats } from './latex.ts';
import { parseDraft } from './parse.ts';

const wrap = (pre: string, body: string) => `\\documentclass{article}\n${pre}\n\\begin{document}\n${body}\n\\end{document}\n`;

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
