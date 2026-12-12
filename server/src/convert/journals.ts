import type { BibEntry } from '../../../shared/bibtex.ts';
import { findCommands, maskComments, tidy, wordStats, type WordStats } from './latex.ts';
import type { Draft } from './parse.ts';

export interface ConvertOptions {
  /** ACS içerik tablosu (TOC) görseli, proje içindeki yol */
  tocImage?: string;
  /** Nano Letters: bölüm başlıklarını kaldır */
  removeHeadings?: boolean;
}

export type CheckLevel = 'error' | 'warning' | 'info' | 'ok';
export interface Check {
  level: CheckLevel;
  message: string;
}

export interface CheckContext {
  draft: Draft;
  /** Gövdenin (\input dosyaları dahil) kelime istatistikleri */
  stats: WordStats;
  abstractWords: number;
  bib: BibEntry[];
  citeKeys: string[];
  headings: string[];
  introWords: number | null;
  options: ConvertOptions;
}

export interface JournalProfile {
  id: string;
  name: string;
  publisher: string;
  articleType: string;
  /** Çıktı projesinin adına eklenen sonek */
  suffix: string;
  /** Kuralların alındığı resmî sayfalar */
  sources: string[];
  options: (keyof ConvertOptions)[];
  /** AI içerik denetiminin odaklanacağı noktalar (İngilizce, modele gider) */
  reviewFocus: string;
  render(d: Draft, o: ConvertOptions): { tex: string; notes: string[] };
  check(ctx: CheckContext): Check[];
}

// --- Ortak parçalar ----------------------------------------------------------

const ENCODING_BLOCK = String.raw`\usepackage{iftex}
\ifXeTeX
  \usepackage{fontspec}   % Tectonic/XeTeX: Unicode fontlar
\else
  \usepackage[utf8]{inputenc}
  \usepackage[T1]{fontenc} % pdfLaTeX (dergi gönderim sistemleri)
\fi`;

const ALWAYS_DROP = new Set(['iftex', 'inputenc', 'fontenc', 'fontspec', 'authblk']);

function packageLines(d: Draft, drop: string[], notes: string[]): string {
  const dropSet = new Set([...ALWAYS_DROP, ...drop]);
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const p of d.packages) {
    if (dropSet.has(p.name)) {
      if (!ALWAYS_DROP.has(p.name) && !seen.has(p.name)) {
        notes.push(`\\usepackage{${p.name}} çıkarıldı: dergi sınıfı bu işi kendisi yapıyor ya da paketle çakışıyor.`);
      }
      seen.add(p.name);
      continue;
    }
    if (seen.has(p.name)) continue;
    seen.add(p.name);
    lines.push(p.options ? `\\usepackage[${p.options}]{${p.name}}` : `\\usepackage{${p.name}}`);
  }
  return lines.join('\n');
}

function preamble(d: Draft, drop: string[], notes: string[]): string {
  return [ENCODING_BLOCK, packageLines(d, drop, notes), d.extraPreamble].filter(Boolean).join('\n');
}

function bibliography(d: Draft): string {
  return d.bibFiles.length ? `\\bibliography{${d.bibFiles.join(',')}}` : '';
}

/** Gövdenin başındaki "Introduction" başlığını kaldırır (ACS: başlıksız giriş). */
function dropIntroHeading(body: string, notes: string[]): string {
  const re = /^\s*\\section\*?\s*\{\s*(Introduction|Giriş)\s*\}\s*(\\label\{([^}]*)\})?\s*/i;
  const m = re.exec(body);
  if (!m) return body;
  notes.push('Giriş bölümünün başlığı kaldırıldı (ACS Nano girişi başlıksız istiyor).');
  if (m[3] && new RegExp(`\\\\(?:ref|autoref|cref)\\{${escapeRe(m[3])}\\}`).test(body)) {
    notes.push(`Uyarı: metinde \\ref{${m[3]}} geçiyor ama giriş başlığı artık yok; bu göndermeyi düzelt.`);
  }
  return body.slice(m[0].length);
}

/** Beyan bölümleri (veri erişimi, katkılar, finansman…) */
const STATEMENT_HEADING = /data\s+availab|veri\s+eri[sş]|acknowledg|funding|author\s+contrib|competing|conflict|abbreviation/i;

/** Bölüm başlıklarını yorum satırına çevirir (Nano Letters: alt başlıksız metin). Beyan bölümlerine dokunmaz. */
function commentOutHeadings(body: string, notes: string[]): string {
  let count = 0;
  const removedLabels: string[] = [];
  const out = body.replace(
    /^([ \t]*)\\(section|subsection|subsubsection)\*?\s*\{([^}]*)\}[ \t]*(\\label\{([^}]*)\})?/gm,
    (all: string, ind: string, _lvl: string, title: string, label?: string, labelName?: string) => {
      if (STATEMENT_HEADING.test(title)) return all;
      count++;
      if (labelName) removedLabels.push(labelName);
      return `${ind}% [SynTeX] Bölüm başlığı kaldırıldı: ${title}${label ? ` ${label}` : ''}`;
    },
  );
  if (count) notes.push(`${count} bölüm başlığı yorum satırına çevrildi (Nano Letters alt başlık kullanmıyor). Beyan bölümleri korundu.`);
  const broken = removedLabels.filter((l) => new RegExp(`\\\\(?:ref|autoref|cref|Cref|nameref)\\{${escapeRe(l)}\\}`).test(out));
  if (broken.length) notes.push(`Uyarı: metinde şu bölüm etiketlerine gönderme var ama başlıkları kaldırıldı: ${broken.join(', ')}. Bu göndermeleri düzelt.`);
  return out;
}

function escapeRe(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const isAcronymLike = (w: string) => /^[A-Z0-9][A-Z0-9-]+$/.test(w) || /\d/.test(w) || /[A-Z].*[A-Z]/.test(w);

/** ACS Nano: anahtar kelimeler küçük harf (kısaltmalar, MoS2 gibi formüller korunur). */
function lowercaseKeywords(keywords: string[]): string[] {
  return keywords.map((k) =>
    k
      .split(/(\s+)/)
      .map((w) => (isAcronymLike(w) ? w : w.charAt(0).toLowerCase() + w.slice(1)))
      .join(''),
  );
}

// --- Ortak denetimler ------------------------------------------------------------

function commonChecks(ctx: CheckContext): Check[] {
  const { draft: d } = ctx;
  const out: Check[] = [];
  if (!d.title) out.push({ level: 'error', message: 'Başlık (\\title) yok.' });
  if (!d.authors.length) out.push({ level: 'error', message: 'Yazar listesi boş.' });
  if (d.authors.length && !d.authors.some((a) => a.corresponding && a.email)) {
    out.push({ level: 'warning', message: 'Sorumlu yazar e-postası bulunamadı (\\email ya da \\thanks içinde e-posta).' });
  }
  if (!d.abstract) out.push({ level: 'error', message: 'Özet (abstract) yok.' });
  if (/\\cite[a-z]*\{|\\footnote\{/.test(d.abstract)) {
    out.push({ level: 'warning', message: 'Özette atıf ya da dipnot var; APS ve ACS özetin kendi başına okunabilmesini, atıf içermemesini istiyor.' });
  }

  const keys = new Set(ctx.bib.map((e) => e.key));
  const missing = [...new Set(ctx.citeKeys.filter((k) => !keys.has(k)))];
  if (missing.length && d.bibFiles.length) {
    out.push({ level: 'error', message: `.bib dosyasında bulunmayan atıflar: ${missing.join(', ')}` });
  }
  const used = new Set(ctx.citeKeys);
  const noTitle = ctx.bib.filter((e) => used.has(e.key) && !e.fields.title && e.type !== 'misc');
  if (noTitle.length) {
    out.push({ level: 'warning', message: `Başlığı olmayan kaynaklar (PRB ve ACS başlık istiyor): ${noTitle.map((e) => e.key).join(', ')}` });
  }
  if (!d.bibFiles.length && !/\\begin\{thebibliography\}/.test(d.body)) {
    out.push({ level: 'warning', message: 'Kaynakça (\\bibliography{…}) bulunamadı.' });
  }
  return out;
}

function limitCheck(value: number, max: number, what: string, hard = true): Check {
  if (value > max) return { level: hard ? 'error' : 'warning', message: `${what}: ${value} kelime, sınır ${max}.` };
  return { level: 'ok', message: `${what}: ${value} kelime (sınır ${max}).` };
}

const hasHeading = (ctx: CheckContext, re: RegExp) => ctx.headings.some((h) => re.test(h));

// --- APS: Physical Review B ------------------------------------------------------

function renderRevtex(d: Draft, journalOpt: string): { tex: string; notes: string[] } {
  const notes: string[] = [];
  const authorLines = d.authors
    .map((a) => {
      const lines = [`\\author{${a.name}}`];
      if (a.email && a.corresponding) lines.push(`\\email{${a.email}}`);
      for (const i of a.affiliations) lines.push(`\\affiliation{${d.affiliations[i]}}`);
      return lines.join('\n');
    })
    .join('\n');
  if (d.keywords.length) notes.push('Anahtar kelimeler çıkarıldı: APS anahtar kelimeleri (PhySH) başvuru sisteminde seçtiriyor.');
  let suppNote = '';
  if (d.supportingInfo) {
    suppNote = `\n% [SynTeX] Ek bilgi bölümü (APS'te "Supplemental Material" ayrı dosya olarak yüklenir;\n% metinde "See Supplemental Material at [URL will be inserted by publisher] for ..." diye atıf yapılır):\n${d.supportingInfo
      .split('\n')
      .map((l) => `% ${l}`)
      .join('\n')}\n`;
    notes.push('Ek bilgi (Supporting Information) yorum satırı olarak sona taşındı; APS bunu ayrı dosya olarak istiyor.');
  }

  const tex = `\\documentclass[aps,${journalOpt},reprint,superscriptaddress]{revtex4-2}

${preamble(d, ['natbib', 'geometry', 'cite', 'titlesec', 'fancyhdr', 'caption', 'abstract'], notes)}

\\begin{document}

\\title{${d.title}}

${authorLines}

\\date{\\today}

\\begin{abstract}
${d.abstract}
\\end{abstract}

\\maketitle

${d.body}
${d.acknowledgments ? `\n\\begin{acknowledgments}\n${d.acknowledgments}\n\\end{acknowledgments}\n` : ''}${suppNote}
${bibliography(d)}
${d.backMatter}
\\end{document}
`;
  return { tex: tidy(tex) + '\n', notes };
}

function apsChecks(ctx: CheckContext): Check[] {
  const out: Check[] = [];
  if (ctx.abstractWords > 500) {
    out.push({
      level: 'warning',
      message: `Özet ${ctx.abstractWords} kelime. PRB resmî bir sınır yazmıyor; APS'nin genel önerisi 500 kelimenin altı.`,
    });
  } else out.push({ level: 'ok', message: `Özet ${ctx.abstractWords} kelime.` });
  if (!hasHeading(ctx, /data\s+availability|veri\s+eri[sş]/i)) {
    out.push({
      level: 'warning',
      message: 'Veri Erişilebilirlik Beyanı (Data Availability Statement) bulunamadı. APS tüm makalelerde istiyor (başvuru sırasında girilir).',
    });
  } else out.push({ level: 'ok', message: 'Veri Erişilebilirlik Beyanı var.' });
  return out;
}

/** APS uzunluk kılavuzuna göre yaklaşık kelime eşdeğeri. */
function apsLength(s: WordStats): { total: number; detail: string } {
  const fig = 150 / 1.5 + 20; // tek sütun, en/boy oranı 1.5 varsayımı
  const total = Math.round(s.text + s.captions + s.displayRows * 16 + s.figures * fig + s.tables * 13 + s.tableRows * 6.5);
  return {
    total,
    detail: `metin ${s.text} + şekil/tablo başlıkları ${s.captions} + ${s.displayRows} denklem satırı ×16 + ${s.figures} şekil ×${fig} + tablolar`,
  };
}

const PRB_SOURCES = ['https://journals.aps.org/prb/authors', 'https://journals.aps.org/authors/length-guide'];

const prb: JournalProfile = {
  id: 'prb',
  name: 'Physical Review B',
  publisher: 'APS',
  articleType: 'Regular Article',
  suffix: 'prb',
  reviewFocus: `Physical Review B (APS), Regular Article. Condensed-matter and materials physics.
- The abstract must be self-contained: state the problem, the approach and the main quantitative results; no citations, no undefined acronyms.
- The introduction should place the work in the context of prior literature and state clearly what is new.
- Physical claims must be supported by data, figures or derivations in the text; flag overstated claims ("first", "novel", "unprecedented") that are not substantiated.
- Methods (computational parameters, sample preparation, measurement conditions) should be detailed enough to reproduce the results.
- Every figure and table should be referred to in the text; equations should be numbered when referenced.
- APS requires a Data Availability Statement.`,
  sources: PRB_SOURCES,
  options: [],
  render: (d) => renderRevtex(d, 'prb'),
  check: (ctx) => [...commonChecks(ctx), ...apsChecks(ctx), { level: 'info', message: 'Regular Article için uzunluk sınırı yok.' }],
};

const prbLetter: JournalProfile = {
  ...prb,
  id: 'prb-letter',
  articleType: 'Letter',
  suffix: 'prb-letter',
  reviewFocus: `Physical Review B (APS), Letter (max. ~4500 word equivalents).
- A Letter must report results of significant importance and broad interest that justify rapid publication; judge whether the manuscript makes this case explicitly.
- The abstract must be self-contained, without citations or undefined acronyms.
- Text must be concise; flag material that could move to the Supplemental Material.
- Claims must be supported by the data shown; flag overstated novelty claims.
- APS requires a Data Availability Statement.`,
  check: (ctx) => {
    const len = apsLength(ctx.stats);
    const lenCheck: Check =
      len.total > 4500
        ? { level: 'error', message: `Uzunluk ≈ ${len.total} kelime eşdeğeri, Letter sınırı 4500 (${len.detail}).` }
        : { level: 'ok', message: `Uzunluk ≈ ${len.total} kelime eşdeğeri, sınır 4500 (${len.detail}).` };
    return [
      ...commonChecks(ctx),
      ...apsChecks(ctx),
      lenCheck,
      { level: 'info', message: 'Şekil eşdeğerleri tek sütun ve 1.5 en/boy oranı varsayılarak hesaplandı; başvuru mektubunda Letter biçimini gerekçelendirmen gerekiyor.' },
    ];
  },
};

// --- ACS: ACS Nano, Nano Letters (achemso) ------------------------------------------

function renderAchemso(d: Draft, o: ConvertOptions, journal: string, manuscript: string, transform: (body: string, notes: string[]) => string, keywords: string[]) {
  const notes: string[] = [];
  const authorLines = d.authors
    .map((a) => {
      const lines = [`\\author{${a.name}}`];
      a.affiliations.forEach((i, n) => lines.push(`\\${n === 0 ? 'affiliation' : 'alsoaffiliation'}{${d.affiliations[i]}}`));
      if (a.email && a.corresponding) lines.push(`\\email{${a.email}}`);
      return lines.join('\n');
    })
    .join('\n');

  let toc = d.tocEntry;
  if (o.tocImage) toc = `\\includegraphics[width=\\linewidth]{${o.tocImage}}`;
  if (!toc) {
    toc = '% [SynTeX] İçerik tablosu (TOC) görselini buraya ekle:\n% \\includegraphics[width=\\linewidth]{figures/toc.png}\nTOC görseli eklenecek.';
  }

  const body = transform(d.body, notes);
  const tex = `\\documentclass[journal=${journal},manuscript=${manuscript}]{achemso}

${preamble(d, ['natbib', 'geometry', 'cite', 'titlesec', 'fancyhdr', 'caption', 'abstract'], notes)}

${authorLines}

\\title{${d.title}}
${keywords.length ? `\\keywords{${keywords.join(', ')}}` : ''}

\\begin{document}

\\begin{tocentry}
${toc}
\\end{tocentry}

\\begin{abstract}
${d.abstract}
\\end{abstract}

${body}
${d.supportingInfo ? `\n\\begin{suppinfo}\n${d.supportingInfo}\n\\end{suppinfo}\n` : ''}${d.acknowledgments ? `\n\\begin{acknowledgement}\n${d.acknowledgments}\n\\end{acknowledgement}\n` : ''}
${bibliography(d)}
${d.backMatter}
\\end{document}
`;
  return { tex: tidy(tex) + '\n', notes };
}

function tocCheck(ctx: CheckContext, required: boolean): Check {
  if (ctx.options.tocImage || ctx.draft.tocEntry) return { level: 'ok', message: 'İçerik tablosu (TOC) görseli var.' };
  return {
    level: required ? 'warning' : 'info',
    message: `İçerik tablosu (TOC) görseli seçilmedi; şablona yer tutucu konacak. ${required ? 'ACS Nano makalelerde zorunlu.' : 'ACS dergileri TOC görseli istiyor.'}`,
  };
}

function figureNotesAcs(): Check {
  return {
    level: 'info',
    message: 'ACS şekil genişliği: tek sütun en fazla 3.33 in (240 pt), çift sütun 4.17–7 in (300–504 pt).',
  };
}

const ACS_COI: Check = {
  level: 'info',
  message: 'Çıkar çatışması beyanı başvuru sisteminde sorumlu yazar tarafından verilir; yoksa "The authors declare no competing financial interest." yazılır.',
};

const acsNano: JournalProfile = {
  id: 'acs-nano',
  name: 'ACS Nano',
  publisher: 'ACS',
  articleType: 'Article',
  suffix: 'acsnano',
  reviewFocus: `ACS Nano (ACS), Article. Nanoscience and nanotechnology across chemistry, physics, materials science, biology and engineering.
- The abstract (about 250 words) must be self-contained, contain no references, and convey the significance to nanoscience.
- The introduction is unheaded and should be at most ~1000 words; it should end with a clear statement of what the work achieves.
- Expected sections: Results and Discussion, Conclusions, Methods/Experimental Section (last text section).
- Assess whether the nanoscale aspect and broad significance are clear to a general nano audience.
- Flag overstated or unsupported claims and missing experimental details needed for reproducibility.
- Keywords: 5-7, lowercase. A graphical table-of-contents entry is required.`,
  sources: ['https://researcher-resources.acs.org/publish/author_guidelines?coden=ancac3'],
  options: ['tocImage'],
  render: (d, o) =>
    renderAchemso(d, o, 'ancac3', 'article', (b, n) => dropIntroHeading(b, n), lowercaseKeywords(d.keywords)),
  check: (ctx) => {
    const out = [...commonChecks(ctx), limitCheck(ctx.abstractWords, 250, 'Özet')];
    const k = ctx.draft.keywords.length;
    out.push(
      k >= 5 && k <= 7
        ? { level: 'ok', message: `${k} anahtar kelime (5–7 isteniyor).` }
        : { level: 'warning', message: `${k} anahtar kelime var; ACS Nano 5–7 küçük harfli anahtar kelime istiyor.` },
    );
    if (ctx.draft.keywords.some((w, i) => w !== lowercaseKeywords(ctx.draft.keywords)[i])) {
      out.push({ level: 'info', message: 'Anahtar kelimeler küçük harfe çevrilecek (kısaltmalar ve formüller korunur).' });
    }
    out.push(tocCheck(ctx, true));
    if (ctx.introWords !== null) out.push(limitCheck(ctx.introWords, 1000, 'Giriş', false));
    if (!hasHeading(ctx, /results|discussion|sonuç|tartışma/i)) out.push({ level: 'warning', message: '"Results and Discussion" bölümü bulunamadı.' });
    if (!hasHeading(ctx, /conclusion|sonuç/i)) out.push({ level: 'warning', message: '"Conclusions" bölümü bulunamadı.' });
    // Beyan bölümleri (veri erişimi, katkılar, finansman…) metin bölümü sayılmaz.
    const textHeadings = ctx.headings.filter((h) => !STATEMENT_HEADING.test(h));
    const methodsIdx = textHeadings.findIndex((h) => /method|experimental|yöntem/i.test(h));
    if (methodsIdx < 0) out.push({ level: 'warning', message: '"Methods" ya da "Experimental Section" bölümü bulunamadı (ACS Nano zorunlu tutuyor).' });
    else if (methodsIdx !== textHeadings.length - 1) {
      out.push({ level: 'warning', message: `"${textHeadings[methodsIdx]}" son metin bölümü olmalı (ACS Nano'da Methods sonda yer alır).` });
    } else out.push({ level: 'ok', message: `"${textHeadings[methodsIdx]}" son metin bölümü.` });
    out.push(figureNotesAcs(), ACS_COI);
    return out;
  },
};

const nanoLetters: JournalProfile = {
  id: 'nano-letters',
  name: 'Nano Letters',
  publisher: 'ACS',
  articleType: 'Letter',
  suffix: 'nanolett',
  reviewFocus: `Nano Letters (ACS), Letter. Short reports of fundamental nanoscience research with broad significance.
- Abstract at most 150 words, self-contained, no references.
- The text should be brief (preferred 1500-4000 words), continuous, without separate section headings; detailed experimental procedures belong in the Supporting Information.
- The opening paragraph must convey why the result matters to a broad nanoscience audience; judge the novelty and the urgency of the finding.
- Flag overstated claims, missing controls, and conclusions not supported by the figures.`,
  sources: ['https://researcher-resources.acs.org/publish/author_guidelines?coden=nalefd'],
  options: ['tocImage', 'removeHeadings'],
  render: (d, o) =>
    renderAchemso(d, o, 'nalefd', 'letter', (b, n) => (o.removeHeadings ? commentOutHeadings(b, n) : b), d.keywords),
  check: (ctx) => {
    const s = ctx.stats;
    const words = s.text + s.captions;
    const out = [...commonChecks(ctx), limitCheck(ctx.abstractWords, 150, 'Özet')];
    out.push(
      words > 4000
        ? { level: 'error', message: `Metin ≈ ${words} kelime; Nano Letters 1500–4000 kelime öneriyor.` }
        : words < 1500
          ? { level: 'info', message: `Metin ≈ ${words} kelime; önerilen aralık 1500–4000.` }
          : { level: 'ok', message: `Metin ≈ ${words} kelime (önerilen 1500–4000).` },
    );
    out.push(
      s.figures > 5
        ? { level: 'warning', message: `${s.figures} şekil var. Rehber bir yerde 3–6, başka bir yerde en fazla 5 şekil diyor; 5'i aşma.` }
        : s.figures < 3
          ? { level: 'info', message: `${s.figures} şekil var; önerilen 3–6 (şemalar dahil).` }
          : { level: 'ok', message: `${s.figures} şekil (önerilen 3–6, en fazla 5).` },
    );
    const contentHeadings = ctx.headings.filter((h) => !STATEMENT_HEADING.test(h));
    if (contentHeadings.length && !ctx.options.removeHeadings) {
      out.push({ level: 'warning', message: `${contentHeadings.length} bölüm başlığı var; Nano Letters ayrı alt başlık istemiyor. "Bölüm başlıklarını kaldır" seçeneğini kullanabilirsin.` });
    }
    out.push(tocCheck(ctx, false), figureNotesAcs(), ACS_COI);
    out.push({ level: 'info', message: 'Deneysel ayrıntıların çoğu Supporting Information\'a taşınmalı.' });
    return out;
  },
};

// --- Genel taslak (article + authblk) ----------------------------------------------

const draftArticle: JournalProfile = {
  id: 'draft',
  name: 'Genel taslak',
  publisher: 'article',
  articleType: 'Dergiden bağımsız',
  suffix: 'taslak',
  reviewFocus: `General physics/nanoscience journal article draft. Assess clarity of the abstract and introduction, whether the novelty is stated, whether claims are supported by the results, reproducibility of methods, and consistency of terminology, notation and figure references.`,
  sources: [],
  options: [],
  render: (d) => {
    const notes: string[] = [];
    const affIds = d.affiliations.map((_, i) => i + 1);
    const authors = d.authors
      .map((a) => {
        const ids = a.affiliations.map((i) => affIds[i]).join(',');
        const thanks = a.corresponding && a.email ? `\\thanks{Sorumlu yazar: \\texttt{${a.email}}}` : '';
        return `\\author[${ids}]{${a.name}${thanks}}`;
      })
      .join('\n');
    const affs = d.affiliations.map((a, i) => `\\affil[${affIds[i]}]{${a}}`).join('\n');
    const pk = d.packages.some((p) => p.name === 'natbib') ? [] : [{ name: 'natbib', options: 'numbers' }];
    const geo = d.packages.some((p) => p.name === 'geometry') ? [] : [{ name: 'geometry', options: 'margin=2.5cm' }];
    const draft = { ...d, packages: [...d.packages, ...pk, ...geo] };
    const tex = `\\documentclass[11pt]{article}

${preamble(draft, [], notes)}
\\usepackage{authblk}

\\title{${d.title}}
${authors}
${affs}
\\date{}

\\begin{document}
\\maketitle

\\begin{abstract}
${d.abstract}
\\end{abstract}
${d.keywords.length ? `\n\\noindent\\textbf{Keywords:} ${d.keywords.join('; ')}\n` : ''}
${d.body}
${d.acknowledgments ? `\n\\section*{Acknowledgments}\n${d.acknowledgments}\n` : ''}${d.supportingInfo ? `\n\\section*{Supporting Information}\n${d.supportingInfo}\n` : ''}
${d.bibFiles.length ? `\\bibliographystyle{plainnat}\n${bibliography(d)}` : ''}
${d.backMatter}
\\end{document}
`;
    return { tex: tidy(tex) + '\n', notes };
  },
  check: (ctx) => commonChecks(ctx),
};

export const JOURNALS: JournalProfile[] = [prb, prbLetter, acsNano, nanoLetters, draftArticle];

/** Gövdedeki bölüm başlıkları (yalnızca \section düzeyi). */
export function sectionHeadings(body: string): string[] {
  return findCommands(maskComments(body), ['section']).map((c) => c.arg.trim());
}

/** "Introduction" bölümünün kelime sayısı (varsa). */
export function introWordCount(body: string): number | null {
  const m = maskComments(body);
  const secs = findCommands(m, ['section']);
  const first = secs[0];
  if (!first || !/introduction|giriş/i.test(first.arg)) return null;
  const end = secs[1]?.start ?? m.length;
  return wordStats(m.slice(first.end, end)).text;
}
