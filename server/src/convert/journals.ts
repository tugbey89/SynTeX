import type { BibEntry } from '../../../shared/bibtex.ts';
import { findCommands, maskComments, tidy, wordStats, type WordStats } from './latex.ts';
import type { Draft } from './parse.ts';

export interface ConvertOptions {
  /** ACS table of contents (TOC) graphic, path within the project */
  tocImage?: string;
  /** Nano Letters: remove section headings */
  removeHeadings?: boolean;
}

export type CheckLevel = 'error' | 'warning' | 'info' | 'ok';
export interface Check {
  level: CheckLevel;
  message: string;
}

export interface CheckContext {
  draft: Draft;
  /** Word statistics of the body (including \input files) */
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
  /** Suffix added to the output project's name */
  suffix: string;
  /** Official pages the requirements come from */
  sources: string[];
  options: (keyof ConvertOptions)[];
  /** What the AI content review should focus on (sent to the model) */
  reviewFocus: string;
  render(d: Draft, o: ConvertOptions): { tex: string; notes: string[] };
  check(ctx: CheckContext): Check[];
}

// --- Shared pieces -----------------------------------------------------------

const ENCODING_BLOCK = String.raw`\usepackage{iftex}
\ifXeTeX
  \usepackage{fontspec}   % Tectonic/XeTeX: Unicode fontlar
\else
  \usepackage[utf8]{inputenc}
  \usepackage[T1]{fontenc} % pdfLaTeX (journal submission systems)
\fi`;

const ALWAYS_DROP = new Set(['iftex', 'inputenc', 'fontenc', 'fontspec', 'authblk']);

function packageLines(d: Draft, drop: string[], notes: string[]): string {
  const dropSet = new Set([...ALWAYS_DROP, ...drop]);
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const p of d.packages) {
    if (dropSet.has(p.name)) {
      if (!ALWAYS_DROP.has(p.name) && !seen.has(p.name)) {
        notes.push(`Removed \\usepackage{${p.name}}: the journal class handles this itself or conflicts with the package.`);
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

/** Removes the "Introduction" heading at the start of the body (ACS: no introduction heading). */
function dropIntroHeading(body: string, notes: string[]): string {
  const re = /^\s*\\section\*?\s*\{\s*(Introduction|Giriş)\s*\}\s*(\\label\{([^}]*)\})?\s*/i;
  const m = re.exec(body);
  if (!m) return body;
  notes.push('Removed the Introduction heading (ACS Nano wants the introduction without a heading).');
  if (m[3] && new RegExp(`\\\\(?:ref|autoref|cref)\\{${escapeRe(m[3])}\\}`).test(body)) {
    notes.push(`Warning: the text uses \\ref{${m[3]}} but the introduction heading is gone; fix this reference.`);
  }
  return body.slice(m[0].length);
}

/** Statement sections (data availability, contributions, funding…); also matches Turkish headings */
const STATEMENT_HEADING = /data\s+availab|veri\s+eri[sş]|acknowledg|funding|author\s+contrib|competing|conflict|abbreviation/i;

/** Turns section headings into comments (Nano Letters: text without subheadings). Leaves statement sections alone. */
function commentOutHeadings(body: string, notes: string[]): string {
  let count = 0;
  const removedLabels: string[] = [];
  const out = body.replace(
    /^([ \t]*)\\(section|subsection|subsubsection)\*?\s*\{([^}]*)\}[ \t]*(\\label\{([^}]*)\})?/gm,
    (all: string, ind: string, _lvl: string, title: string, label?: string, labelName?: string) => {
      if (STATEMENT_HEADING.test(title)) return all;
      count++;
      if (labelName) removedLabels.push(labelName);
      return `${ind}% [SynTeX] Section heading removed: ${title}${label ? ` ${label}` : ''}`;
    },
  );
  if (count) notes.push(`Turned ${count} section ${count === 1 ? 'heading' : 'headings'} into comments (Nano Letters doesn't use subheadings). Statement sections were kept.`);
  const broken = removedLabels.filter((l) => new RegExp(`\\\\(?:ref|autoref|cref|Cref|nameref)\\{${escapeRe(l)}\\}`).test(out));
  if (broken.length) notes.push(`Warning: the text references these section labels, but their headings were removed: ${broken.join(', ')}. Fix these references.`);
  return out;
}

function escapeRe(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const isAcronymLike = (w: string) => /^[A-Z0-9][A-Z0-9-]+$/.test(w) || /\d/.test(w) || /[A-Z].*[A-Z]/.test(w);

/** ACS Nano: lowercase keywords (abbreviations and formulas such as MoS2 are kept). */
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
  if (!d.title) out.push({ level: 'error', message: 'No title (\\title).' });
  if (!d.authors.length) out.push({ level: 'error', message: 'The author list is empty.' });
  if (d.authors.length && !d.authors.some((a) => a.corresponding && a.email)) {
    out.push({ level: 'warning', message: 'No corresponding author email found (an email in \\email or \\thanks).' });
  }
  if (!d.abstract) out.push({ level: 'error', message: 'No abstract.' });
  if (/\\cite[a-z]*\{|\\footnote\{/.test(d.abstract)) {
    out.push({ level: 'warning', message: 'The abstract contains a citation or footnote; APS and ACS want the abstract to stand alone without citations.' });
  }

  const keys = new Set(ctx.bib.map((e) => e.key));
  const missing = [...new Set(ctx.citeKeys.filter((k) => !keys.has(k)))];
  if (missing.length && d.bibFiles.length) {
    out.push({ level: 'error', message: `Citations missing from the .bib file: ${missing.join(', ')}` });
  }
  const used = new Set(ctx.citeKeys);
  const noTitle = ctx.bib.filter((e) => used.has(e.key) && !e.fields.title && e.type !== 'misc');
  if (noTitle.length) {
    out.push({ level: 'warning', message: `References without a title (PRB and ACS require titles): ${noTitle.map((e) => e.key).join(', ')}` });
  }
  if (!d.bibFiles.length && !/\\begin\{thebibliography\}/.test(d.body)) {
    out.push({ level: 'warning', message: 'No bibliography (\\bibliography{…}) found.' });
  }
  return out;
}

function limitCheck(value: number, max: number, what: string, hard = true): Check {
  if (value > max) return { level: hard ? 'error' : 'warning', message: `${what}: ${value} words, limit ${max}.` };
  return { level: 'ok', message: `${what}: ${value} words (limit ${max}).` };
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
  if (d.keywords.length) notes.push('Removed keywords: APS has you choose keywords (PhySH) in the submission system.');
  let suppNote = '';
  if (d.supportingInfo) {
    suppNote = `\n% [SynTeX] Supporting information (at APS, "Supplemental Material" is uploaded as a separate file;\n% cite it in the text as "See Supplemental Material at [URL will be inserted by publisher] for ..."):\n${d.supportingInfo
      .split('\n')
      .map((l) => `% ${l}`)
      .join('\n')}\n`;
    notes.push('Moved Supporting Information to the end as comments; APS wants it as a separate file.');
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
      message: `Abstract is ${ctx.abstractWords} words. PRB states no official limit; APS generally recommends under 500 words.`,
    });
  } else out.push({ level: 'ok', message: `Abstract is ${ctx.abstractWords} words.` });
  if (!hasHeading(ctx, /data\s+availability|veri\s+eri[sş]/i)) {
    out.push({
      level: 'warning',
      message: 'No Data Availability Statement found. APS requires one for all papers (entered during submission).',
    });
  } else out.push({ level: 'ok', message: 'Data Availability Statement present.' });
  return out;
}

/** Approximate word equivalents per the APS length guide. */
function apsLength(s: WordStats): { total: number; detail: string } {
  const fig = 150 / 1.5 + 20; // assumes single column, aspect ratio 1.5
  const total = Math.round(s.text + s.captions + s.displayRows * 16 + s.figures * fig + s.tables * 13 + s.tableRows * 6.5);
  return {
    total,
    detail: `text ${s.text} + figure/table captions ${s.captions} + ${s.displayRows} equation lines ×16 + ${s.figures} figures ×${fig} + tables`,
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
  check: (ctx) => [...commonChecks(ctx), ...apsChecks(ctx), { level: 'info', message: 'Regular Articles have no length limit.' }],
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
        ? { level: 'error', message: `Length ≈ ${len.total} word equivalents, Letter limit 4500 (${len.detail}).` }
        : { level: 'ok', message: `Length ≈ ${len.total} word equivalents, limit 4500 (${len.detail}).` };
    return [
      ...commonChecks(ctx),
      ...apsChecks(ctx),
      lenCheck,
      { level: 'info', message: 'Figure equivalents assume single-column figures with a 1.5 aspect ratio; you need to justify the Letter format in your cover letter.' },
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
    toc = '% [SynTeX] Add the table of contents (TOC) graphic here:\n% \\includegraphics[width=\\linewidth]{figures/toc.png}\nTOC graphic to be added.';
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
  if (ctx.options.tocImage || ctx.draft.tocEntry) return { level: 'ok', message: 'Table of contents (TOC) graphic present.' };
  return {
    level: required ? 'warning' : 'info',
    message: `No table of contents (TOC) graphic selected; a placeholder will be added. ${required ? 'ACS Nano requires one for articles.' : 'ACS journals ask for a TOC graphic.'}`,
  };
}

function figureNotesAcs(): Check {
  return {
    level: 'info',
    message: 'ACS figure widths: single column up to 3.33 in (240 pt), double column 4.17–7 in (300–504 pt).',
  };
}

const ACS_COI: Check = {
  level: 'info',
  message: 'The corresponding author gives the conflict of interest statement in the submission system; if none, it reads "The authors declare no competing financial interest."',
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
    const out = [...commonChecks(ctx), limitCheck(ctx.abstractWords, 250, 'Abstract')];
    const k = ctx.draft.keywords.length;
    out.push(
      k >= 5 && k <= 7
        ? { level: 'ok', message: `${k} keywords (5–7 required).` }
        : { level: 'warning', message: `${k} keywords; ACS Nano wants 5–7 lowercase keywords.` },
    );
    if (ctx.draft.keywords.some((w, i) => w !== lowercaseKeywords(ctx.draft.keywords)[i])) {
      out.push({ level: 'info', message: 'Keywords will be lowercased (abbreviations and formulas are kept).' });
    }
    out.push(tocCheck(ctx, true));
    if (ctx.introWords !== null) out.push(limitCheck(ctx.introWords, 1000, 'Introduction', false));
    if (!hasHeading(ctx, /results|discussion|sonuç|tartışma/i)) out.push({ level: 'warning', message: 'No "Results and Discussion" section found.' });
    if (!hasHeading(ctx, /conclusion|sonuç/i)) out.push({ level: 'warning', message: 'No "Conclusions" section found.' });
    // Statement sections (data availability, contributions, funding…) don't count as text sections.
    const textHeadings = ctx.headings.filter((h) => !STATEMENT_HEADING.test(h));
    const methodsIdx = textHeadings.findIndex((h) => /method|experimental|yöntem/i.test(h));
    if (methodsIdx < 0) out.push({ level: 'warning', message: 'No "Methods" or "Experimental Section" found (ACS Nano requires one).' });
    else if (methodsIdx !== textHeadings.length - 1) {
      out.push({ level: 'warning', message: `"${textHeadings[methodsIdx]}" should be the last text section (ACS Nano puts Methods at the end).` });
    } else out.push({ level: 'ok', message: `"${textHeadings[methodsIdx]}" is the last text section.` });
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
    const out = [...commonChecks(ctx), limitCheck(ctx.abstractWords, 150, 'Abstract')];
    out.push(
      words > 4000
        ? { level: 'error', message: `Text ≈ ${words} words; Nano Letters recommends 1500–4000 words.` }
        : words < 1500
          ? { level: 'info', message: `Text ≈ ${words} words; the recommended range is 1500–4000.` }
          : { level: 'ok', message: `Text ≈ ${words} words (recommended 1500–4000).` },
    );
    out.push(
      s.figures > 5
        ? { level: 'warning', message: `${s.figures} figures. The guidelines say 3–6 in one place and at most 5 in another; don't exceed 5.` }
        : s.figures < 3
          ? { level: 'info', message: `${s.figures} figures; 3–6 recommended (including schemes).` }
          : { level: 'ok', message: `${s.figures} figures (3–6 recommended, at most 5).` },
    );
    const contentHeadings = ctx.headings.filter((h) => !STATEMENT_HEADING.test(h));
    if (contentHeadings.length && !ctx.options.removeHeadings) {
      out.push({ level: 'warning', message: `${contentHeadings.length} section headings; Nano Letters doesn't want separate subheadings. You can use the "Remove section headings" option.` });
    }
    out.push(tocCheck(ctx, false), figureNotesAcs(), ACS_COI);
    out.push({ level: 'info', message: 'Most experimental details should move to the Supporting Information.' });
    return out;
  },
};

// --- General draft (article + authblk) ---------------------------------------------

const draftArticle: JournalProfile = {
  id: 'draft',
  name: 'General draft',
  publisher: 'article',
  articleType: 'Journal-independent',
  suffix: 'draft',
  reviewFocus: `General physics/nanoscience journal article draft. Assess clarity of the abstract and introduction, whether the novelty is stated, whether claims are supported by the results, reproducibility of methods, and consistency of terminology, notation and figure references.`,
  sources: [],
  options: [],
  render: (d) => {
    const notes: string[] = [];
    const affIds = d.affiliations.map((_, i) => i + 1);
    const authors = d.authors
      .map((a) => {
        const ids = a.affiliations.map((i) => affIds[i]).join(',');
        const thanks = a.corresponding && a.email ? `\\thanks{Corresponding author: \\texttt{${a.email}}}` : '';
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

/** Section headings in the body (\section level only). */
export function sectionHeadings(body: string): string[] {
  return findCommands(maskComments(body), ['section']).map((c) => c.arg.trim());
}

/** Word count of the "Introduction" section (if any). */
export function introWordCount(body: string): number | null {
  const m = maskComments(body);
  const secs = findCommands(m, ['section']);
  const first = secs[0];
  if (!first || !/introduction|giriş/i.test(first.arg)) return null;
  const end = secs[1]?.start ?? m.length;
  return wordStats(m.slice(first.end, end)).text;
}
