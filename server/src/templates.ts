/**
 * Starter files for new projects: written out from `files`, or copied from a folder under
 * server/templates (`dir`), for templates that ship class files, styles and figures.
 */
export const TEMPLATES: Record<string, { label: string; files?: Record<string, string>; dir?: string }> = {
  article: {
    label: 'Blank paper (convertible to journal formats)',
    files: {
      'main.tex': String.raw`\documentclass[11pt]{article}

\usepackage{iftex}
\ifXeTeX
  \usepackage{fontspec}   % Tectonic/XeTeX: Unicode fonts
\else
  \usepackage[utf8]{inputenc}
  \usepackage[T1]{fontenc} % pdfLaTeX (journal submission systems)
\fi
\usepackage{amsmath,amssymb}
\usepackage{graphicx}
\usepackage{booktabs}
\usepackage[numbers]{natbib}
\usepackage[margin=2.5cm]{geometry}
\usepackage{hyperref}
\usepackage{authblk}

% --- Paper details ----------------------------------------------------------
% Write authors and affiliations in this form; "Convert to journal" reads it.
% Put the corresponding author's email inside \thanks.
\title{Paper Title}
\author[1]{First Author\thanks{Corresponding author: \texttt{email@example.edu}}}
\author[1,2]{Second Author}
\affil[1]{Department, University, City, Country}
\affil[2]{Second Institution, City, Country}
\date{}

\begin{document}
\maketitle

\begin{abstract}
Abstract goes here.
\end{abstract}

\noindent\textbf{Keywords:} keyword one; keyword two

\section{Introduction}
\label{sec:intro}

\section{Results and Discussion}
\label{sec:results}

\section{Conclusions}
\label{sec:conclusions}

\section{Methods}
\label{sec:methods}

\section*{Data Availability}
The data that support the findings of this study are available from the corresponding author upon reasonable request.

\section*{Acknowledgments}

\section*{Supporting Information}

\bibliographystyle{plainnat}
\bibliography{refs}

\end{document}
`,
      'refs.bib': '',
      'figures/.keep': '',
    },
  },
  iucr: {
    label: 'IUCr journals (Acta Cryst., J. Appl. Cryst., IUCrJ…)',
    dir: 'iucr',
  },
};
