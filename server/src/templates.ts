/** Yeni projeler için başlangıç dosyaları. */
export const TEMPLATES: Record<string, { label: string; files: Record<string, string> }> = {
  article: {
    label: 'Boş makale',
    files: {
      'main.tex': String.raw`\documentclass[11pt]{article}

\usepackage{iftex}
\ifXeTeX
  \usepackage{fontspec}   % Tectonic/XeTeX: Unicode fontlar (ş, ğ, ı...)
\else
  \usepackage[utf8]{inputenc}
  \usepackage[T1]{fontenc} % pdfLaTeX (dergi gönderim sistemleri)
\fi
\usepackage{amsmath,amssymb}
\usepackage{graphicx}
\usepackage{booktabs}
\usepackage[numbers]{natbib}
\usepackage[margin=2.5cm]{geometry}
\usepackage{hyperref}

\title{Makale Başlığı}
\author{
  Ad Soyad\thanks{Kurum, Şehir. \texttt{eposta@ornek.edu}}
}
\date{}

\begin{document}
\maketitle

\begin{abstract}
Özet buraya.
\end{abstract}

\noindent\textbf{Keywords:} anahtar; kelimeler

\section{Introduction}
\label{sec:intro}

\section{Method}
\label{sec:method}

\section{Results}
\label{sec:results}

\section{Conclusion}
\label{sec:conclusion}

\bibliographystyle{plainnat}
\bibliography{refs}

\end{document}
`,
      'refs.bib': '',
      'figures/.keep': '',
    },
  },
};
