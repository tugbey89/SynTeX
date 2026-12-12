/** Yeni projeler için başlangıç dosyaları. */
export const TEMPLATES: Record<string, { label: string; files: Record<string, string> }> = {
  article: {
    label: 'Boş makale (dergiye dönüştürülebilir)',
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
\usepackage{authblk}

% --- Makale bilgileri -----------------------------------------------------
% Yazarları ve kurumları bu biçimde yaz; "Dergiye dönüştür" bu yapıyı okur.
% Sorumlu yazarın e-postasını \thanks içine koy.
\title{Makale Başlığı}
\author[1]{Ad Soyad\thanks{Sorumlu yazar: \texttt{eposta@ornek.edu}}}
\author[1,2]{İkinci Yazar}
\affil[1]{Bölüm, Üniversite, Şehir, Ülke}
\affil[2]{İkinci Kurum, Şehir, Ülke}
\date{}

\begin{document}
\maketitle

\begin{abstract}
Özet buraya.
\end{abstract}

\noindent\textbf{Keywords:} anahtar; kelimeler

\section{Introduction}
\label{sec:intro}

\section{Results and Discussion}
\label{sec:results}

\section{Conclusions}
\label{sec:conclusions}

\section{Methods}
\label{sec:methods}

\section*{Data Availability}
Bu çalışmanın verileri makul talep üzerine sorumlu yazardan temin edilebilir.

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
};
