import type { Draft } from './parse.ts';

/**
 * "Journal look": a preview layout that resembles the published page of a journal (two columns,
 * Times-like text, the publisher's masthead colours, running heads and heading styles), measured
 * from published papers. It is for reading and sharing a preprint, not for submission: the
 * submission templates (REVTeX, achemso, elsarticle) stay the default.
 *
 * Everything the look adds to the preamble sits between LOOK_BEGIN and LOOK_END, so a converted
 * file parses back without it. Publisher logos, DOIs, volume numbers and dates are not reproduced.
 */
export type LookFamily = 'aps' | 'aip' | 'acs' | 'rsc' | 'elsevier';

export interface Look {
  family: LookFamily;
  /** Journal name as printed in the masthead and running heads */
  journal: string;
  /** Journal home page shown in the masthead (AIP, ACS) */
  url?: string;
  /** Article type tag (AIP band, ACS tag box) */
  tag?: string;
}

export const LOOK_BEGIN = '% [SynTeX] journal look: begin';
export const LOOK_END = '% [SynTeX] journal look: end';
/** The general draft's layout options (line spacing, line numbers, two-column front matter) */
export const LAYOUT_BEGIN = '% [SynTeX] layout: begin';
export const LAYOUT_END = '% [SynTeX] layout: end';

/** Colours sampled from published pages. */
export const LOOK_COLORS = {
  aip: 'BA1B32', // AIP masthead band
  acs: '2250A9', // ACS rules, tags, links
  acsBox: 'EEEEEE', // ACS abstract box
  rscBand: '8B9CB0', // RSC "PAPER" band
  rscText: '3D3D3D', // RSC journal name
  rscLink: '1F3B68',
  elsevier: 'E7E7E7', // Elsevier masthead box
  elsevierLink: '2196D1', // Elsevier links, citations and author marks
} as const;

export function lookBlock(lines: string): string {
  return `${LOOK_BEGIN}\n\\makeatletter\n${lines.trim()}\n\\makeatother\n${LOOK_END}`;
}

/** In two columns \textwidth spans both columns: single-column floats get \columnwidth instead. */
export function columnFloats(body: string, notes: string[]): string {
  let count = 0;
  const out = body.replace(/\\begin\{(figure|table)\}[\s\S]*?\\end\{\1\}/g, (env) =>
    env.replace(/\\textwidth(?![a-zA-Z])/g, () => {
      count++;
      return '\\columnwidth';
    }),
  );
  if (count) notes.push(`Two-column layout: ${count} \\textwidth ${count === 1 ? 'width' : 'widths'} inside figure/table changed to \\columnwidth. Use figure* for figures that should span both columns.`);
  return out;
}

// --- Authors ---------------------------------------------------------------------

const ACS_MARKS = ['†', '‡', '§', '∥', '⊥', '#', '¶', '∇', '◆', '○'];

function joinNames(names: string[], oxford: boolean): string {
  if (names.length < 2) return names.join('');
  return `${names.slice(0, -1).join(', ')}${oxford && names.length > 2 ? ',' : ''} and ${names[names.length - 1]}`;
}

interface Front {
  authors: string;
  affils: string;
  corr: string;
}

function front(d: Draft, family: LookFamily): Front {
  const mark = (i: number) =>
    family === 'acs' ? ACS_MARKS[i % ACS_MARKS.length] : family === 'rsc' ? String.fromCharCode(97 + (i % 26)) : String(i + 1);
  const corrMark = family === 'aip' ? 'a)' : '*';
  const corr = d.authors.filter((a) => a.corresponding && a.email);
  const names = d.authors.map((a) => {
    const marks = a.affiliations.map(mark);
    if (a.corresponding && a.email) marks[family === 'acs' ? 'unshift' : 'push'](corrMark);
    if (!marks.length) return a.name;
    return `${a.name}\\textsuperscript{${marks.join(',')}}`;
  });
  const authors = joinNames(names, family === 'acs');
  const affils = d.affiliations.map((a, i) => `\\textsuperscript{${mark(i)}}${a}`).join('\\par\n');
  const emails = corr.map((a) => `\\texttt{${a.email}}`);
  let corrText = '';
  if (emails.length) {
    corrText =
      family === 'aip'
        ? `\\textsuperscript{a)}Author${corr.length > 1 ? 's' : ''} to whom correspondence should be addressed: ${emails.join(', ')}`
        : `\\textsuperscript{*}E-mail: ${emails.join(', ')}`;
  }
  return { authors, affils, corr: corrText };
}

// --- Article-based looks (AIP, ACS, RSC) --------------------------------------------

export interface ArticleLookInput {
  d: Draft;
  look: Look;
  /** Encoding, font and package lines (already filtered for the look) */
  preamble: string;
  body: string;
  keywords: string[];
  tocImage?: string;
  bibliography: string;
}

const GEOMETRY: Record<'aip' | 'acs' | 'rsc', string> = {
  aip: 'letterpaper,top=0.95in,bottom=0.8in,hmargin=0.6in,columnsep=0.25in,headheight=24pt,headsep=14pt,footskip=24pt',
  acs: 'letterpaper,top=0.9in,bottom=0.8in,hmargin=0.7in,columnsep=0.3in,headheight=16pt,headsep=12pt,footskip=24pt',
  rsc: 'paperwidth=210mm,paperheight=275mm,top=20mm,bottom=18mm,hmargin=16mm,columnsep=6mm,headheight=14pt,headsep=10pt,footskip=20pt',
};

/** Packages the look loads or configures itself. */
export const LOOK_DROP = ['natbib', 'cite', 'geometry', 'titlesec', 'fancyhdr', 'abstract', 'authblk', 'caption', 'xcolor', 'color', 'titling', 'sectsty'];

const SUPP_TITLE = { aip: 'Supplementary Material', acs: 'Associated Content', rsc: 'Electronic supplementary information' };
const ACK_TITLE = { aip: 'Acknowledgments', acs: 'Acknowledgments', rsc: 'Acknowledgements' };

export function renderArticleLook(x: ArticleLookInput): string {
  const { d, look } = x;
  const fam = look.family as 'aip' | 'acs' | 'rsc';
  const f = front(d, fam);
  const bst = { aip: 'aipnum4-2', acs: 'achemso', rsc: 'rsc' }[fam];

  const style = { aip: aipStyle, acs: acsStyle, rsc: rscStyle }[fam](look, f, x);
  const common = String.raw`\usepackage{xcolor}
\usepackage{titlesec}
\usepackage{fancyhdr}
\usepackage{caption}
\@ifpackageloaded{hyperref}{}{\usepackage{hyperref}}
\hypersetup{colorlinks=true,linkcolor=SynLink,citecolor=SynLink,urlcolor=SynLink}
% Metadata only: the title block below is built from these macros
\renewcommand{\author}[2][]{}
\providecommand{\affil}[2][]{}
\providecommand{\keywords}[1]{}
\renewcommand{\keywords}[1]{\gdef\SynLookKeywords{#1}}
\let\SynLookKeywords\@empty
\let\SynLookAbstract\@empty
\RenewDocumentEnvironment{abstract}{+b}{\gdef\SynLookAbstract{#1}}{}
\newcommand{\SynLookAuthors}{${f.authors}}
\newcommand{\SynLookAffils}{${f.affils}}
\def\SynLookCorr{${f.corr}}
\setlength{\parindent}{1em}
\renewcommand{\maketitle}{\twocolumn[{\SynLookFront}]\thispagestyle{SynFirst}\SynLookAfterFront}`;

  const authorLines = d.authors
    .map((a) => {
      const ids = a.affiliations.map((i) => i + 1).join(',');
      const thanks = a.corresponding && a.email ? `\\thanks{Corresponding author: \\texttt{${a.email}}}` : '';
      return `\\author[${ids}]{${a.name}${thanks}}`;
    })
    .join('\n');
  const affs = d.affiliations.map((a, i) => `\\affil[${i + 1}]{${a}}`).join('\n');

  const tex = `\\documentclass[9pt,twocolumn]{extarticle}

${x.preamble}
\\usepackage[${GEOMETRY[fam]}]{geometry}
\\usepackage[numbers,super,sort&compress]{natbib}
${lookBlock(`${common}\n${style}`)}

\\title{${d.title}}
${authorLines}
${affs}
\\date{}
${x.keywords.length && fam === 'acs' ? `\\keywords{${x.keywords.join(', ')}}` : ''}

\\begin{document}

\\begin{abstract}
${d.abstract}
\\end{abstract}

\\maketitle

${x.body}
${d.supportingInfo ? `\n\\section*{${SUPP_TITLE[fam]}}\n${d.supportingInfo}\n` : ''}${d.acknowledgments ? `\n\\section*{${ACK_TITLE[fam]}}\n${d.acknowledgments}\n` : ''}
${x.bibliography ? `\\bibliographystyle{${bst}}\n${x.bibliography}` : ''}
${d.backMatter}
\\end{document}
`;
  return tex;
}

/** AIP Publishing: red band with journal name and URL on every page, sans-serif headings. */
function aipStyle(look: Look, f: Front): string {
  const c = LOOK_COLORS.aip;
  return String.raw`\definecolor{SynAccent}{HTML}{${c}}
\definecolor{SynLink}{HTML}{${c}}
\newcommand{\SynLookBand}{\makebox[\textwidth][l]{%
  \fboxsep=0pt\fboxrule=1pt%
  \colorbox{SynAccent}{\makebox[\dimexpr\textwidth-12em\relax][l]{\rule[-.55em]{0pt}{1.75em}\hspace{1.2em}\color{white}\sffamily\bfseries\fontsize{10.5}{12}\selectfont ${look.journal}\hfill ${(look.tag ?? 'ARTICLE').toUpperCase()}\hspace{1.2em}}}%
  \hspace{1em}%
  \fcolorbox{SynAccent}{white}{\makebox[\dimexpr11em-2pt\relax][c]{\rule[-.55em]{0pt}{1.75em}\color{SynAccent}\sffamily\bfseries\fontsize{9.5}{12}\selectfont ${look.url ?? ''}}}}}
\fancypagestyle{SynFirst}{\fancyhf{}\renewcommand{\headrulewidth}{0pt}\fancyhead[L]{\SynLookBand}\fancyfoot[R]{\sffamily\footnotesize\thepage}\fancyfoot[L]{\sffamily\footnotesize ${look.journal}}}
\pagestyle{fancy}\fancyhf{}\renewcommand{\headrulewidth}{0pt}
\fancyhead[L]{\SynLookBand}
\fancyfoot[R]{\sffamily\footnotesize\thepage}
\fancyfoot[L]{\sffamily\footnotesize ${look.journal}}
\newcommand{\SynLookFront}{\raggedright\parindent=0pt
  \vspace*{6pt}
  {\sffamily\bfseries\fontsize{19}{23}\selectfont\@title\par}
  \vspace{10pt}{\color{black}\hrule height .8pt}\vspace{8pt}
  {\sffamily\fontsize{10}{13}\selectfont\SynLookAuthors\par}
  \vspace{8pt}{\hrule height .4pt}\vspace{6pt}
  {\sffamily\bfseries\footnotesize AFFILIATIONS\par}\vspace{3pt}
  {\sffamily\fontsize{7.5}{9.5}\selectfont\SynLookAffils\par
   \ifx\SynLookCorr\@empty\else\vspace{4pt}\SynLookCorr\par\fi}
  \vspace{8pt}{\hrule height .4pt}\vspace{6pt}
  {\sffamily\bfseries\footnotesize ABSTRACT\par}\vspace{3pt}
  {\fontsize{9}{11}\selectfont\SynLookAbstract\par}
  \vspace{8pt}{\hrule height .8pt}\vspace{14pt}}
\newcommand{\SynLookAfterFront}{}
\renewcommand{\thesection}{\Roman{section}}
\renewcommand{\thesubsection}{\thesection.\Alph{subsection}}
\renewcommand{\thesubsubsection}{\thesubsection.\arabic{subsubsection}}
\titleformat{\section}{\sffamily\bfseries\fontsize{8.5}{10}\selectfont}{\thesection.}{.5em}{\MakeUppercase}
\titleformat{\subsection}{\sffamily\bfseries\fontsize{8.5}{10}\selectfont}{\Alph{subsection}.}{.5em}{}
\titleformat{\subsubsection}{\sffamily\bfseries\itshape\fontsize{8.5}{10}\selectfont}{\arabic{subsubsection}.}{.5em}{}
\titlespacing*{\section}{0pt}{12pt}{6pt}
\titlespacing*{\subsection}{0pt}{9pt}{4pt}
\captionsetup{font={small},labelfont={bf,sf},labelsep=period}
\AtBeginDocument{\renewcommand{\figurename}{FIG.}\renewcommand{\tablename}{TABLE}}`;
}

/** ACS: blue rules and tags, abstract in a grey box, "■ INTRODUCTION" headings. */
function acsStyle(look: Look, f: Front, x: ArticleLookInput): string {
  const c = LOOK_COLORS.acs;
  const abstractBody = x.tocImage
    ? String.raw`\begin{minipage}[t]{.62\linewidth}\SynLookAbstractLabel\ \SynLookAbstract\end{minipage}\hfill
      \begin{minipage}[t]{.34\linewidth}\vspace{0pt}\includegraphics[width=\linewidth]{${x.tocImage}}\end{minipage}`
    : String.raw`\SynLookAbstractLabel\ \SynLookAbstract`;
  return String.raw`\definecolor{SynAccent}{HTML}{${c}}
\definecolor{SynLink}{HTML}{${c}}
\definecolor{SynBox}{HTML}{${LOOK_COLORS.acsBox}}
\newcommand{\SynLookTag}{{\fboxsep=2.5pt\colorbox{SynAccent}{\makebox[4.5em]{\color{white}\sffamily\footnotesize ${look.tag ?? 'Article'}}}}}
\newcommand{\SynLookAbstractLabel}{{\color{SynAccent}\sffamily\bfseries ABSTRACT:}}
\fancypagestyle{SynFirst}{\fancyhf{}\renewcommand{\headrule}{}\fancyfoot[C]{\footnotesize\thepage}}
\pagestyle{fancy}\fancyhf{}
\fancyhead[L]{\color{SynAccent}\sffamily\bfseries\small ${look.journal}}
\fancyhead[C]{\color{SynAccent}\sffamily\bfseries\footnotesize ${look.url ?? ''}}
\fancyhead[R]{\SynLookTag}
\renewcommand{\headrule}{{\color{SynAccent}\hrule height .8pt}}
\fancyfoot[C]{\footnotesize\thepage}
\newcommand{\SynLookFront}{\raggedright\parindent=0pt
  {\sffamily\bfseries\fontsize{20}{23}\selectfont ${look.journal}\par}
  \vspace{6pt}
  \makebox[\textwidth]{\color{SynAccent}\sffamily\bfseries\footnotesize ${look.url ?? ''}\hfill\SynLookTag}\par
  {\color{SynAccent}\hrule height .8pt}
  \vspace{14pt}
  {\sffamily\bfseries\fontsize{16}{19.5}\selectfont\@title\par}
  \vspace{9pt}
  {\fontsize{11}{14}\selectfont\SynLookAuthors\par}
  \vspace{6pt}
  {\fontsize{8}{10}\selectfont\itshape\SynLookAffils\par}
  \vspace{10pt}
  {\color{SynAccent}\hrule height .5pt}
  {\fboxsep=8pt\colorbox{SynBox}{\parbox{\dimexpr\textwidth-16pt\relax}{\fontsize{9}{11}\selectfont\justifying
    ${abstractBody}
    \ifx\SynLookKeywords\@empty\else\par\vspace{5pt}{\color{SynAccent}\sffamily\bfseries KEYWORDS:}\ \textit{\SynLookKeywords}\fi}}}
  \vspace{14pt}}
\providecommand{\justifying}{\leftskip=0pt\rightskip=0pt\parfillskip=0pt plus 1fil}
\newcommand{\SynLookAfterFront}{\ifx\SynLookCorr\@empty\else{\renewcommand{\thefootnote}{}\footnotetext{\SynLookCorr}}\fi}
\titleformat{\section}{\sffamily\bfseries\fontsize{9}{11}\selectfont}{}{0pt}{{\color{SynAccent}\rule{.6em}{.6em}}\hspace{.45em}\MakeUppercase}
\titleformat{\subsection}[runin]{\bfseries\normalsize}{}{0pt}{}[.]
\titleformat{\subsubsection}[runin]{\itshape\normalsize}{}{0pt}{}[.]
\titlespacing*{\section}{0pt}{12pt}{6pt}
\titlespacing*{\subsection}{0pt}{8pt}{.5em}
\titlespacing*{\subsubsection}{0pt}{6pt}{.5em}
\captionsetup{font={small},labelfont={bf},labelsep=period}`;
}

/** RSC: journal name, grey-blue "PAPER" band, sans-serif title, abstract and headings. */
function rscStyle(look: Look, f: Front): string {
  return String.raw`\definecolor{SynBand}{HTML}{${LOOK_COLORS.rscBand}}
\definecolor{SynText}{HTML}{${LOOK_COLORS.rscText}}
\definecolor{SynLink}{HTML}{${LOOK_COLORS.rscLink}}
\fancypagestyle{SynFirst}{\fancyhf{}\renewcommand{\headrulewidth}{0pt}\fancyfoot[L]{\sffamily\footnotesize\thepage\ \textbar\ \textit{${look.journal}}}}
\pagestyle{fancy}\fancyhf{}\renewcommand{\headrulewidth}{0pt}
\fancyhead[L]{\sffamily\footnotesize\ifodd\value{page} ${look.journal}\else\textbf{Paper}\fi}
\fancyhead[R]{\sffamily\footnotesize\ifodd\value{page}\textbf{Paper}\else{} ${look.journal}\fi}
\fancyfoot[L]{\sffamily\footnotesize\ifodd\value{page}\else\thepage\ \textbar\ \textit{${look.journal}}\fi}
\fancyfoot[R]{\sffamily\footnotesize\ifodd\value{page}\textit{${look.journal}}\ \textbar\ \thepage\fi}
\newcommand{\SynLookFront}{\raggedright\parindent=0pt
  {\color{SynText}\sffamily\fontsize{22}{25}\selectfont ${look.journal}\par}
  \vspace{10pt}
  {\fboxsep=0pt\colorbox{SynBand}{\makebox[\textwidth][l]{\rule[-.6em]{0pt}{1.9em}\hspace{.8em}\color{white}\sffamily\fontsize{13}{15}\selectfont PAPER}}\par}
  \vspace{16pt}
  \hspace*{.26\textwidth}\begin{minipage}[t]{.74\textwidth}\raggedright
    {\sffamily\bfseries\fontsize{15}{18}\selectfont\@title\par}
    \vspace{9pt}
    {\sffamily\fontsize{10}{13}\selectfont\SynLookAuthors\par}
    \vspace{10pt}
    {\sffamily\fontsize{8}{10.5}\selectfont\justifying\SynLookAbstract\par}
  \end{minipage}\par
  \vspace{18pt}}
\providecommand{\justifying}{\leftskip=0pt\rightskip=0pt\parfillskip=0pt plus 1fil}
\newcommand{\SynLookAfterFront}{{\renewcommand{\thefootnote}{}\footnotetext{\fontsize{7}{8.5}\selectfont\SynLookAffils
  \ifx\SynLookCorr\@empty\else\par\SynLookCorr\fi}}}
\titleformat{\section}{\sffamily\fontsize{12}{14}\selectfont}{\thesection.}{.5em}{}
\titleformat{\subsection}{\sffamily\bfseries\fontsize{9.5}{11.5}\selectfont}{\thesubsection}{.5em}{}
\titleformat{\subsubsection}{\sffamily\itshape\fontsize{9}{11}\selectfont}{\thesubsubsection}{.5em}{}
\titlespacing*{\section}{0pt}{14pt}{6pt}
\titlespacing*{\subsection}{0pt}{10pt}{4pt}
\captionsetup{font={small},labelfont={bf},labelsep=space}
\AtBeginDocument{\renewcommand{\figurename}{Fig.}}`;
}

// --- Class-based looks (APS REVTeX, Elsevier elsarticle) ---------------------------------

/** Coloured instead of boxed links, as in the journals' PDFs (only if the draft loads hyperref). */
const LINKS = String.raw`\@ifpackageloaded{hyperref}{\hypersetup{colorlinks=true,linkcolor=blue!60!black,citecolor=blue!60!black,urlcolor=blue!60!black}}{}`;

/**
 * APS: REVTeX's reprint layout already matches the journal; the look adds the running head
 * ("PHYSICAL REVIEW B" on page 1, first author et al. on later pages), drawn at shipout so the
 * class's own page styles are untouched.
 */
export function apsLookBlock(look: Look, firstAuthor: string): string {
  // REVTeX doesn't load xcolor; the link colours need it
  const j = look.journal.toUpperCase();
  const who = firstAuthor ? String.raw`\MakeUppercase{${firstAuthor}}~\textit{et al.}` : '';
  return lookBlock(String.raw`\usepackage{xcolor}
${LINKS}
\newcommand{\SynLookHead}{%
  \ifnum\value{page}=1 \hfill ${j}\hfill
  \else\ifodd\value{page} ${j}\hfill ${who}%
  \else ${who}\hfill ${j}\fi\fi}
\AddToHook{shipout/foreground}{\put(0,0){\makebox[0pt][l]{\hspace*{\dimexpr1in+\oddsidemargin\relax}%
  \raisebox{-\dimexpr1in+\topmargin+\headheight\relax}[0pt][0pt]{\makebox[\textwidth][s]{\footnotesize\SynLookHead}}}}}`);
}

/**
 * Running-head author as on Elsevier pages: "R.F. dos Santos et al." Given names become initials;
 * lower-case particles (dos, van, de …) stay with the surname.
 */
export function elsevierRunningAuthor(names: string[]): string {
  const short = (name: string) => {
    const parts = name.replace(/\\[a-zA-Z]+\{[^}]*\}/g, '').trim().split(/\s+/).filter(Boolean);
    if (parts.length < 2 || /[\\{}]/.test(name)) return name.trim();
    let i = parts.length - 1;
    while (i > 1 && /^\p{Ll}/u.test(parts[i - 1])) i--;
    const initials = parts
      .slice(0, i)
      .map((p) => p.split('-').map((q) => `${[...q][0]}.`).join('-'))
      .join('');
    return `${initials} ${parts.slice(i).join(' ')}`;
  };
  if (!names.length) return '';
  if (names.length === 1) return short(names[0]);
  if (names.length === 2) return `${short(names[0])} and ${short(names[1])}`;
  return `${short(names[0])} et al.`;
}

/**
 * Elsevier (elsarticle 5p, restyled), measured from a 2026 Carbon article: 210 × 280 mm page,
 * Charis SIL 8/10.5 pt text (STIX Two math) in two columns, grey masthead box between thin and thick rules,
 * flush-left title, blue author marks, an ARTICLE INFO column (keywords) beside the ABSTRACT,
 * "Fig. 1." captions and italic running heads.
 */
export function elsevierLookBlock(look: Look, runningAuthor: string): string {
  const url = look.url ?? '';
  return lookBlock(String.raw`\usepackage{xcolor}
\usepackage{etoolbox}
\usepackage{fancyhdr}
\usepackage{caption}
\@ifpackageloaded{hyperref}{}{\usepackage{hyperref}}
\definecolor{SynBox}{HTML}{${LOOK_COLORS.elsevier}}
\definecolor{SynLink}{HTML}{${LOOK_COLORS.elsevierLink}}
\hypersetup{colorlinks=true}
% URLs and DOIs in the text font
\AtBeginDocument{\urlstyle{same}\@ifundefined{DeclareUrlCommand}{}{\DeclareUrlCommand\path{\urlstyle{same}}}}
\AtBeginDocument{\hypersetup{linkcolor=SynLink,citecolor=SynLink,urlcolor=SynLink}}
% Page: 210 x 280 mm, two 252 pt columns, 66 lines
\geometry{paperwidth=210mm,paperheight=280mm,left=37.7pt,textwidth=522pt,top=51.1pt,textheight=692.5pt,
  headheight=9pt,headsep=7.1pt,footskip=21.4pt,columnsep=18pt}
% Type sizes (text 8 pt)
\renewcommand\normalsize{\@setfontsize\normalsize{8}{10.5}%
  \abovedisplayskip 6\p@ \@plus2\p@ \@minus2\p@ \belowdisplayskip\abovedisplayskip
  \abovedisplayshortskip\z@ \@plus2\p@ \belowdisplayshortskip 4\p@ \@plus2\p@ \@minus2\p@
  \let\@listi\@listI}
\renewcommand\small{\@setfontsize\small{7.2}{9.58}}
\renewcommand\footnotesize{\@setfontsize\footnotesize{7.2}{9.58}}
\renewcommand\scriptsize{\@setfontsize\scriptsize{6.4}{8.6}}
\renewcommand\tiny{\@setfontsize\tiny{5}{6}}
\renewcommand\large{\@setfontsize\large{10.6}{12.9}}
\renewcommand\Large{\@setfontsize\Large{13.5}{17.2}}
\renewcommand\LARGE{\@setfontsize\LARGE{14}{17}}
\normalsize
\setlength{\topskip}{10pt}
\setlength{\parindent}{12pt}
\setlength{\footnotesep}{7pt}
\skip\footins=14pt plus 4pt minus 2pt
\renewcommand\footnoterule{\kern-3\p@\hrule width 36pt height .4pt\kern 2.6\p@}
\long\def\@makefntext#1{\parindent 12pt\noindent\hb@xt@ 10pt{\hss\@makefnmark}\hspace{2pt}#1}
% Headings: bold and italic text size, a line of space above and below
\renewcommand\section{\@startsection{section}{1}{\z@}{10.5\p@ \@plus 3\p@ \@minus 2\p@}{10.5\p@ \@plus 2\p@ \@minus 1\p@}{\normalfont\normalsize\bfseries\boldmath}}
\renewcommand\subsection{\@startsection{subsection}{2}{\z@}{10.5\p@ \@plus 3\p@ \@minus 2\p@}{10.5\p@ \@plus 2\p@ \@minus 1\p@}{\normalfont\normalsize\itshape}}
\renewcommand\subsubsection{\@startsection{subsubsection}{3}{\z@}{10.5\p@ \@plus 3\p@ \@minus 2\p@}{10.5\p@ \@plus 2\p@ \@minus 1\p@}{\normalfont\normalsize\itshape}}
% Captions: "Fig. 1." run in; "Table 1" on a line of its own; table text 6.4 pt
\captionsetup{font=small,labelfont=bf,labelsep=period,justification=justified,singlelinecheck=true,skip=6pt}
\captionsetup[table]{labelsep=newline,justification=raggedright,singlelinecheck=false,skip=4pt}
\AtBeginEnvironment{table}{\scriptsize}
\AtBeginEnvironment{table*}{\scriptsize}
\AtBeginDocument{\renewcommand{\figurename}{Fig.}}
% References 6.4 pt
\def\bibfont{\fontsize{6.4}{8}\selectfont}
\setlength{\bibsep}{\z@}
% Running heads: author and journal in italics, page number centred below
\pagestyle{fancy}\fancyhf{}\renewcommand{\headrulewidth}{0pt}
\fancyhead[L]{\scriptsize\itshape ${runningAuthor}}
\fancyhead[R]{\scriptsize\itshape ${look.journal}}
\fancyfoot[C]{\scriptsize\thepage}
\fancypagestyle{pprintTitle}{\fancyhf{}\renewcommand{\headrulewidth}{0pt}%
  \fancyhead[C]{\small\color{SynLink}${look.journal}}}
% E-mail footnote: "E-mail address:" with the address in link colour
\patchcmd{\printFirstPageNotes}{Email address}{E-mail address}{}{}
\patchcmd{\printFirstPageNotes}{Email addresses}{E-mail addresses}{}{}
\gdef\emailauthor#1#2{\stepcounter{ead}%
  \g@addto@macro\@elseads{\raggedright\let\corref\@gobble\def\@@tmp{#1}%
    \eadsep{\color{SynLink}\expandafter\strip@prefix\meaning\@@tmp} (#2)\def\eadsep{\unskip,\space}}}
% Abstract and keywords are kept and set side by side under the title
\let\SynLookAbstract\@empty
\let\SynLookKeywords\@empty
\RenewDocumentEnvironment{abstract}{+b}{\gdef\SynLookAbstract{#1}}{}
\RenewDocumentEnvironment{keyword}{+b}{\gdef\SynLookKeywords{#1}}{}
\newcommand{\SynLookSpaced}[1]{{\fontsize{7}{22.05}\selectfont\ifdefined\addfontfeatures\addfontfeatures{LetterSpace=40}\fi#1}}
\newcommand{\SynLookMasthead}{%
  \vspace*{4.8pt}\hrule height .5pt\vskip 5.95pt
  {\fboxsep\z@\colorbox{SynBox}{\vbox to 64.8pt{\hsize\textwidth\offinterlineskip
    \vskip 7pt
    \hbox to\hsize{\hss\smash{\fontsize{8}{8}\selectfont Contents lists available at {\color{SynLink}ScienceDirect}}\hss}
    \vskip 27.8pt
    \hbox to\hsize{\hss\smash{\fontsize{14}{14}\selectfont ${look.journal}}\hss}
    \vskip 27.3pt
    \hbox to\hsize{\hss\smash{\sffamily\fontsize{7.5}{7.5}\selectfont journal homepage: {\color{SynLink}${url}}}\hss}
    \vss}}}\par
  \vskip 6.3pt\hrule height 2.6pt}
\newcommand{\SynLookRule}{\par\hrule height .5pt\prevdepth\z@}
\long\def\MaketitleBox{%
  \resetTitleCounters
  \def\baselinestretch{1}%
  \begingroup\parindent\z@\parskip\z@
  \SynLookMasthead
  \vskip 24.3pt\prevdepth\z@
  {\raggedright\rightskip\dimexpr.14\textwidth\relax plus 1fil\Large\@title\par}%
  \vskip 12.1pt
  {\raggedright\rightskip\dimexpr.14\textwidth\relax plus 1fil\let\normalsize\relax\let\SynSup\textsuperscript
   \def\textsuperscript##1{\,\SynSup{\color{SynLink}##1}}%
   \large\elsauthors\par}%
  \vskip 7.75pt
  {\raggedright\let\SynSup\textsuperscript\def\textsuperscript##1{\SynSup{\upshape##1}\,}%
   \scriptsize\itshape\elsaddress\par}%
  \vskip 9.8pt\SynLookRule
  {\fontsize{7}{22.05}\selectfont\noindent
   \begin{minipage}[t]{134pt}\raggedright
     \SynLookSpaced{ARTICLE INFO}\par\vskip 9.5pt\SynLookRule
     \ifx\SynLookKeywords\@empty\else
       {\scriptsize\def\sep{\par}\textit{Keywords:}\par\SynLookKeywords\par}\fi
   \end{minipage}\hfill
   \begin{minipage}[t]{357pt}
     \SynLookSpaced{ABSTRACT}\par\vskip 9.5pt\SynLookRule
     {\small\SynLookAbstract\strut\par}
   \end{minipage}\par}%
  \vskip 5.2pt\hrule height .5pt
  \vskip 21.4pt
  \endgroup}`);
}
