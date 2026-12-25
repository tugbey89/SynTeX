import type { BibEntry } from '../../../shared/bibtex.ts';
import { findCommands, maskComments, tidy, wordStats, type WordStats } from './latex.ts';
import { LAYOUT_BEGIN, LAYOUT_END, LOOK_DROP, apsLookBlock, columnFloats, elsevierLookBlock, elsevierRunningAuthor, renderArticleLook, type Look } from './look.ts';
import type { Draft } from './parse.ts';

export interface ConvertOptions {
  /** ACS table of contents (TOC) graphic, path within the project */
  tocImage?: string;
  /** Nano Letters: remove section headings */
  removeHeadings?: boolean;
  /** Times-like text and math fonts (TeX Gyre Termes / newtx) instead of Latin Modern */
  timesFont?: boolean;
  /** Preview layout styled after the published journal page (columns, fonts, masthead colours); implies timesFont */
  journalLook?: boolean;
  // --- General draft layout (left out: the draft's earlier defaults) ---
  /** One or two text columns; in two columns the title, abstract and keywords span both */
  columns?: 'one' | 'two';
  /** [1] numbers, superscript numbers, or (Author, year) */
  citeStyle?: 'numbers' | 'super' | 'authoryear';
  /** Numbered styles: references listed in order of first citation, or alphabetically */
  refOrder?: 'citation' | 'alphabetical';
  fontSize?: 10 | 11 | 12;
  lineSpacing?: 'single' | 'onehalf' | 'double';
  /** Line numbers in the margin (for review) */
  lineNumbers?: boolean;
  paper?: 'a4' | 'letter';
}

/** The general draft's layout options, as offered in the convert dialog */
export const DRAFT_LAYOUT_OPTIONS = ['columns', 'citeStyle', 'refOrder', 'fontSize', 'lineSpacing', 'lineNumbers', 'paper'] as const satisfies (keyof ConvertOptions)[];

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
  /**
   * The body of a new, empty manuscript for this journal: section headings in the journal's
   * order, without text (see skeleton.ts). Left out: DEFAULT_SKELETON.
   */
  skeleton?: string[];
}

// --- Skeleton headings for an empty main file ------------------------------------

const sec = (title: string) => `\\section{${title}}`;
/** Unnumbered statement section (data availability, declarations…) */
const stmt = (title: string) => `\\section*{${title}}`;

export const DEFAULT_SKELETON = [sec('Introduction'), sec('Methods'), sec('Results'), sec('Discussion'), sec('Conclusions')];
const APS_SKELETON = [...DEFAULT_SKELETON, stmt('Data Availability')];
const AIP_SKELETON = [
  sec('Introduction'),
  sec('Methods'),
  sec('Results and Discussion'),
  sec('Conclusions'),
  stmt('Author Declarations'),
  stmt('Data Availability'),
];
/** ACS full articles with a labeled introduction and the experimental part before the results */
const ACS_SKELETON = [sec('Introduction'), sec('Experimental Section'), sec('Results and Discussion'), sec('Conclusions')];
/** ACS journals without an introduction heading: an unheaded opening, results, and the methods at the end */
const unheadedIntroSkeleton = (journal: string, methods: string) => [
  `% [SynTeX] Introduction: ${journal} starts the text without a heading`,
  sec('Results and Discussion'),
  sec('Conclusions'),
  sec(methods),
];
const CHEM_SKELETON = [sec('Introduction'), sec('Experimental'), sec('Results and Discussion'), sec('Conclusions')];
/** With RSC's statement headings in place, renderRsc adds no placeholder text under them. */
const RSC_SKELETON = [...CHEM_SKELETON, stmt('Author contributions'), stmt('Conflicts of interest'), stmt('Data availability')];
const ELSEVIER_SKELETON = [
  ...CHEM_SKELETON,
  stmt('CRediT authorship contribution statement'),
  stmt('Declaration of competing interest'),
  stmt('Data availability'),
];

// --- Shared pieces -----------------------------------------------------------

const ENCODING_BLOCK = String.raw`\usepackage{iftex}
\ifXeTeX
  \usepackage{fontspec}   % Tectonic/XeTeX: Unicode fonts
\else
  \usepackage[utf8]{inputenc}
  \usepackage[T1]{fontenc} % pdfLaTeX (journal submission systems)
\fi`;

/**
 * Times-like fonts. Kept in one \ifXeTeX block so that a converted file parses back cleanly.
 * XeTeX: TeX Gyre Termes (text, with ş, ğ, ı) and Heros (sans) by file name, which works in
 * Tectonic and TeX Live alike, plus newtx math; pdfLaTeX: newtxtext/newtxmath.
 */
const TIMES_BLOCK = String.raw`\usepackage{iftex}
\ifXeTeX
  \usepackage{newtxmath}  % Times-like math (loads amsmath)
  \usepackage[no-math]{fontspec}
  \setmainfont{texgyretermes}[Extension=.otf, UprightFont=*-regular, BoldFont=*-bold, ItalicFont=*-italic, BoldItalicFont=*-bolditalic]
  \setsansfont{texgyreheros}[Extension=.otf, UprightFont=*-regular, BoldFont=*-bold, ItalicFont=*-italic, BoldItalicFont=*-bolditalic]
  % Digits, \sin, \mathrm, \mathbf and \mathit in math: newtx's Times instead of Latin Modern
  \DeclareSymbolFont{operators}{OT1}{ntxtlf}{m}{n}
  \SetSymbolFont{operators}{bold}{OT1}{ntxtlf}{b}{n}
  \SetMathAlphabet{\mathbf}{normal}{OT1}{ntxtlf}{b}{n}
  \SetMathAlphabet{\mathit}{normal}{OT1}{ntxtlf}{m}{it}
\else
  \usepackage[utf8]{inputenc}
  \usepackage[T1]{fontenc} % pdfLaTeX (journal submission systems)
  \usepackage{newtxtext,newtxmath}
\fi`;

/**
 * Elsevier journal look: Charis SIL, the text face of Elsevier's journal pages (TeX Gyre Termes if
 * the font isn't installed), with STIX Two math as in the journals (stix2 without its text fonts,
 * after amsmath as stix2 asks). One \ifXeTeX block, like the Times block, so the file parses back cleanly.
 */
const CHARIS_BLOCK = String.raw`\usepackage{iftex}
\ifXeTeX
  \usepackage{amsmath}
  \usepackage[notext]{stix2}  % STIX Two math
  \usepackage[no-math]{fontspec}
  \IfFontExistsTF{CharisSIL-Regular.ttf}
    {\setmainfont{CharisSIL}[Extension=.ttf, UprightFont=*-Regular, BoldFont=*-Bold, ItalicFont=*-Italic, BoldItalicFont=*-BoldItalic]}
    {\setmainfont{texgyretermes}[Extension=.otf, UprightFont=*-regular, BoldFont=*-bold, ItalicFont=*-italic, BoldItalicFont=*-bolditalic]}
  \setsansfont{texgyreheros}[Extension=.otf, UprightFont=*-regular, BoldFont=*-bold, ItalicFont=*-italic, BoldItalicFont=*-bolditalic]
\else
  \usepackage[utf8]{inputenc}
  \usepackage[T1]{fontenc} % pdfLaTeX (journal submission systems)
  \usepackage{amsmath}
  \usepackage[notext]{stix2}  % STIX Two math
  \IfFileExists{charissil.sty}{\usepackage{charissil}}{\usepackage{newtxtext}}
\fi`;

/** Font packages that clash with the Times block (newtxmath already provides the amssymb symbols). */
const TIMES_DROP = ['amssymb', 'mathptmx', 'times', 'txfonts', 'pxfonts', 'newtxtext', 'newtxmath', 'lmodern', 'helvet', 'mathpazo', 'libertine', 'unicode-math'];
/** The Charis/STIX block: also amsfonts and other STIX packages, whose symbols stix2 already defines. */
const CHARIS_DROP = [...TIMES_DROP, 'amsfonts', 'stix', 'stix2'];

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

function preamble(d: Draft, drop: string[], notes: string[], o: ConvertOptions = {}, font: 'times' | 'charis' = 'times'): string {
  if (!o.timesFont) return [ENCODING_BLOCK, packageLines(d, drop, notes), d.extraPreamble].filter(Boolean).join('\n');
  const fontDrop = font === 'charis' ? CHARIS_DROP : TIMES_DROP;
  const clashing = [...new Set(d.packages.map((p) => p.name).filter((n) => fontDrop.includes(n)))];
  if (clashing.length) {
    notes.push(
      font === 'charis'
        ? `Fonts: removed ${clashing.map((n) => `\\usepackage{${n}}`).join(', ')} (STIX Two provides these symbols or they would override the fonts).`
        : `Times font: removed ${clashing.map((n) => `\\usepackage{${n}}`).join(', ')} (newtx provides these symbols or they would override the font).`,
    );
  }
  notes.push(
    font === 'charis'
      ? 'Fonts: Charis SIL for text and STIX Two for math, as on the journal pages (TeX Gyre Termes for text if Charis isn\'t installed).'
      : 'Times-like font: TeX Gyre Termes for text and newtx for math (newtxtext/newtxmath when the journal compiles with pdfLaTeX).',
  );
  // Dropped quietly: the note above already lists them.
  // Both TIMES_BLOCK (via newtxmath) and CHARIS_BLOCK load amsmath; forward any amsmath options
  // via \PassOptionsToPackage and drop the user's \usepackage[...]{amsmath} to avoid Option clash.
  const amsOpts = d.packages
    .filter((p) => p.name === 'amsmath' && p.options)
    .map((p) => p.options!)
    .join(',');
  const passAms = amsOpts ? `\\PassOptionsToPackage{${amsOpts}}{amsmath}` : '';
  const quiet = { ...d, packages: d.packages.filter((p) => !fontDrop.includes(p.name) && !(amsOpts && p.name === 'amsmath')) };
  return [passAms, font === 'charis' ? CHARIS_BLOCK : TIMES_BLOCK, packageLines(quiet, drop, notes), d.extraPreamble].filter(Boolean).join('\n');
}

function bibliography(d: Draft): string {
  return d.bibFiles.length ? `\\bibliography{${d.bibFiles.join(',')}}` : '';
}

function lookNote(look: Look): string {
  return `Journal look: a two-column preview styled after the published ${look.journal.replace(/\\&/g, '&')} page (fonts, masthead colours, running heads, heading styles). Use it to read or share a preprint; to submit, convert again without this option. Logos, DOI and volume details aren't reproduced.`;
}

/** Inserts a look block into a class-based template, right before \begin{document}. */
function withLookBlock(tex: string, block: string): string {
  return tex.replace(/\n\\begin\{document\}/, `\n${block}\n\n\\begin{document}`);
}

/** AIP, ACS and RSC looks: an article-based two-column layout built from the draft. */
function renderLook(d: Draft, o: ConvertOptions, look: Look, body: string, notes: string[], keywords: string[] = []) {
  notes.push(lookNote(look));
  const draft = { ...d, packages: d.packages.filter((p) => !LOOK_DROP.includes(p.name)) };
  const tex = renderArticleLook({
    d,
    look,
    preamble: preamble(draft, [], notes, { ...o, timesFont: true }),
    body: columnFloats(body, notes),
    keywords,
    tocImage: o.tocImage,
    bibliography: bibliography(d),
  });
  return { tex: tidy(tex) + '\n', notes };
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
function commentOutHeadings(body: string, notes: string[], journal = 'Nano Letters', keep?: RegExp): string {
  const masked = maskComments(body);
  const cmds = findCommands(masked, ['section', 'subsection', 'subsubsection']);
  let count = 0;
  const removedLabels: string[] = [];
  let out = body;
  // Walk in reverse so earlier offsets stay valid while splicing.
  for (let i = cmds.length - 1; i >= 0; i--) {
    const c = cmds[i];
    const lineStart = out.lastIndexOf('\n', c.start - 1) + 1;
    const ind = out.slice(lineStart, c.start);
    if (!/^[ \t]*$/.test(ind)) continue; // only headings on their own line
    const title = out.slice(c.start, c.end);
    // Extract the actual unmasked argument text for heading-name checks
    if (STATEMENT_HEADING.test(c.arg) || keep?.test(c.arg)) continue;
    const lineEndIdx = out.indexOf('\n', c.end);
    const lineEnd = lineEndIdx < 0 ? out.length : lineEndIdx;
    const tail = out.slice(c.end, lineEnd);
    const labelMatch = /^([ \t]*)(\\label\{([^}]*)\})([\s\S]*)$/.exec(tail);
    const label = labelMatch ? labelMatch[2] : '';
    if (labelMatch?.[3]) removedLabels.push(labelMatch[3]);
    const rest = labelMatch ? labelMatch[4] : tail;
    count++;
    // Text after the heading on the same line stays text, on the next line
    const after = rest.trim() ? `\n${ind}${rest.trimStart()}` : '';
    const replacement = `${ind}% [SynTeX] Section heading removed: ${title}${label}${after}`;
    out = out.slice(0, lineStart) + replacement + out.slice(lineEnd);
  }
  if (count) notes.push(`Turned ${count} section ${count === 1 ? 'heading' : 'headings'} into comments (${journal} doesn't use subheadings). Statement sections${keep ? ' and the methods heading' : ''} were kept.`);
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

const REVTEX_LOOKS: Record<string, Look> = {
  prb: { family: 'aps', journal: 'Physical Review B' },
  prl: { family: 'aps', journal: 'Physical Review Letters' },
  apl: { family: 'aip', journal: 'Applied Physics Letters', url: 'pubs.aip.org/aip/apl', tag: 'Article' },
};

function renderRevtex(
  d: Draft,
  o: ConvertOptions,
  journalOpt: string,
  publisher: 'aps' | 'aip' = 'aps',
  transform: (body: string, notes: string[]) => string = (b) => b,
  look: Look | undefined = REVTEX_LOOKS[journalOpt],
): { tex: string; notes: string[] } {
  const notes: string[] = [];
  const authorLines = d.authors
    .map((a) => {
      const lines = [`\\author{${a.name}}`];
      if (a.email && a.corresponding) lines.push(`\\email{${a.email}}`);
      for (const i of a.affiliations) lines.push(`\\affiliation{${d.affiliations[i]}}`);
      return lines.join('\n');
    })
    .join('\n');
  if (d.keywords.length) {
    notes.push(
      publisher === 'aps'
        ? 'Removed keywords: APS has you choose keywords (PhySH) in the submission system.'
        : 'Removed keywords: AIP journals take keywords in the submission system, not in the manuscript.',
    );
  }
  let suppNote = '';
  if (d.supportingInfo && publisher === 'aip') {
    suppNote = `\n\\section*{Supplementary Material}\n% [SynTeX] AIP wants a short paragraph describing the supplementary material here; upload the material itself as a separate SI.pdf.\n${d.supportingInfo}\n`;
    notes.push('Put the Supporting Information under "Supplementary Material"; AIP wants the material itself as a separate file (SI.pdf).');
  } else if (d.supportingInfo) {
    suppNote = `\n% [SynTeX] Supporting information (at APS, "Supplemental Material" is uploaded as a separate file;\n% cite it in the text as "See Supplemental Material at [URL will be inserted by publisher] for ..."):\n${d.supportingInfo
      .split('\n')
      .map((l) => `% ${l}`)
      .join('\n')}\n`;
    notes.push('Moved Supporting Information to the end as comments; APS wants it as a separate file.');
  }

  let body = transform(d.body, notes);
  const useLook = o.journalLook && look;
  if (useLook && look.family === 'aip') return renderLook(d, o, look, body, notes);
  if (useLook) body = columnFloats(body, notes);
  let tex = `\\documentclass[${publisher},${journalOpt},reprint,superscriptaddress]{revtex4-2}

${preamble(d, ['natbib', 'geometry', 'cite', 'titlesec', 'fancyhdr', 'caption', 'abstract'], notes, useLook ? { ...o, timesFont: true } : o)}

\\begin{document}

\\title{${d.title}}

${authorLines}

\\date{\\today}

\\begin{abstract}
${d.abstract}
\\end{abstract}

\\maketitle

${body}
${publisher === 'aip' ? suppNote : ''}${d.acknowledgments ? `\n\\begin{acknowledgments}\n${d.acknowledgments}\n\\end{acknowledgments}\n` : ''}${publisher === 'aps' ? suppNote : ''}
${bibliography(d)}
${d.backMatter}
\\end{document}
`;
  if (useLook) {
    tex = withLookBlock(tex, apsLookBlock(look, d.authors[0]?.name ?? ''));
    notes.push(lookNote(look));
  }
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
  render: (d, o) => renderRevtex(d, o, 'prb'),
  skeleton: APS_SKELETON,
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

const ACS_LOOKS: Record<string, { journal: string; url: string }> = {
  ancac3: { journal: 'ACS Nano', url: 'www.acsnano.org' },
  nalefd: { journal: 'Nano Letters', url: 'pubs.acs.org/NanoLett' },
  jpclcd: { journal: 'The Journal of Physical Chemistry Letters', url: 'pubs.acs.org/JPCL' },
  jpccck: { journal: 'The Journal of Physical Chemistry C', url: 'pubs.acs.org/JPCC' },
  aamick: { journal: 'ACS Applied Materials & Interfaces', url: 'www.acsami.org' },
  cmatex: { journal: 'Chemistry of Materials', url: 'pubs.acs.org/cm' },
};

/**
 * achemso's mciteplus defines its subitem widths at the first \bibitem, so a reference list with no
 * entries (a draft that cites nothing yet) stops at \end{mcitethebibliography} with "Undefined
 * control sequence". These give them a starting value; mciteplus replaces both at the first
 * \bibitem, so once the paper cites something they change nothing.
 */
const ACHEMSO_EMPTY_BIB = String.raw`% [SynTeX] Lets achemso print the reference list while nothing is cited yet
\makeatletter
\providecommand*{\mcitemaxwidthsubitem}{0}
\providecommand*{\@mcitecorrectmaxwidthsubitem}{0}
\makeatother`;

const CITE_CMD = /\\(?:no)?cite[a-zA-Z]*\*?\s*[[{]/;

/** Whether nothing in the draft's text cites a reference (\cite, \citep, \nocite…). */
function citesNothing(d: Draft): boolean {
  return ![d.abstract, d.body, d.acknowledgments, d.supportingInfo, d.backMatter, d.tocEntry].some((t) => CITE_CMD.test(t));
}

function renderAchemso(d: Draft, o: ConvertOptions, journal: string, manuscript: string, transform: (body: string, notes: string[]) => string, keywords: string[]) {
  const notes: string[] = [];
  const acsLook = ACS_LOOKS[journal];
  if (o.journalLook && acsLook) {
    const look: Look = { family: 'acs', journal: acsLook.journal.replace(/&/g, '\\&'), url: acsLook.url, tag: manuscript === 'letter' ? 'Letter' : 'Article' };
    return renderLook(d, o, look, transform(d.body, notes), notes, keywords);
  }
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

${preamble(d, ['natbib', 'geometry', 'cite', 'titlesec', 'fancyhdr', 'caption', 'abstract'], notes, o)}
${d.bibFiles.length && citesNothing(d) ? ACHEMSO_EMPTY_BIB : ''}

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

function tocCheck(ctx: CheckContext, required: boolean, journal = 'ACS Nano', size?: string): Check {
  if (ctx.options.tocImage || ctx.draft.tocEntry) return { level: 'ok', message: 'Table of contents (TOC) graphic present.' };
  return {
    level: required ? 'warning' : 'info',
    message: `No table of contents (TOC) graphic selected; a placeholder will be added. ${required ? `${journal} requires one${size ? ` (${size})` : ''}.` : 'ACS journals ask for a TOC graphic.'}`,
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
  skeleton: unheadedIntroSkeleton('ACS Nano', 'Methods'),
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
  skeleton: unheadedIntroSkeleton('Nano Letters', 'Methods'),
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

// --- APS: Physical Review Letters ------------------------------------------------

const prl: JournalProfile = {
  id: 'prl',
  name: 'Physical Review Letters',
  publisher: 'APS',
  articleType: 'Letter',
  suffix: 'prl',
  reviewFocus: `Physical Review Letters (APS), Letter (max. 3750 words, about four journal pages, plus up to two pages of End Matter).
- Editors hold Letters to a very high standard of novelty, importance, interest and presentation; PRL papers should "combine impact, innovation, and interest": substantially advance a field, open a new area, or solve a critical outstanding problem. Judge whether the manuscript makes this case explicitly and early.
- The paper must be accessible to physicists outside the subfield; flag jargon and an opening that does not state the broad significance.
- Claims must be supported by the data shown; flag overstated novelty and conclusions that need material only in the Supplemental Material.
- Text must be concise; flag material that could move to End Matter or the Supplemental Material.
- APS requires a Data Availability Statement.`,
  sources: ['https://journals.aps.org/prl/authors', 'https://journals.aps.org/authors/length-guide'],
  options: [],
  render: (d, o) => renderRevtex(d, o, 'prl'),
  skeleton: APS_SKELETON,
  check: (ctx) => {
    const len = apsLength(ctx.stats);
    return [
      ...commonChecks(ctx),
      ...apsChecks(ctx),
      len.total > 3750
        ? { level: 'error', message: `Length ≈ ${len.total} word equivalents, PRL limit 3750 (${len.detail}).` }
        : { level: 'ok', message: `Length ≈ ${len.total} word equivalents, limit 3750 (${len.detail}).` },
      { level: 'info', message: 'Up to two pages of End Matter (appendices) don\'t count toward the limit. PRL also asks for a 100-word justification of the Letter at submission.' },
    ];
  },
};

// --- AIP: Applied Physics Letters, Applied Physics Reviews (REVTeX aip) -------------

/** Statement sections every AIP article needs (Author Declarations, Data Availability). */
function aipChecks(ctx: CheckContext): Check[] {
  const out: Check[] = [limitCheck(ctx.abstractWords, 250, 'Abstract (one paragraph)')];
  out.push(
    hasHeading(ctx, /data\s+availab|veri\s+eri[sş]/i)
      ? { level: 'ok', message: 'Data Availability statement present.' }
      : { level: 'warning', message: 'No Data Availability statement found; AIP requires one after the acknowledgments.' },
  );
  out.push(
    hasHeading(ctx, /author\s+declaration|conflict|competing/i)
      ? { level: 'ok', message: 'Author Declarations / Conflict of Interest section present.' }
      : { level: 'warning', message: 'No "Author Declarations" section found. AIP requires a Conflict of Interest statement (even if there is none) and a CRediT author contributions statement.' },
  );
  out.push({ level: 'info', message: 'AIP figure widths: single column up to 8.5 cm (3.37 in), double column up to 17 cm (6.69 in). Alt text is required for every figure and table.' });
  return out;
}

const apl: JournalProfile = {
  id: 'apl',
  name: 'Applied Physics Letters',
  publisher: 'AIP',
  articleType: 'Letter',
  suffix: 'apl',
  reviewFocus: `Applied Physics Letters (AIP), Letter. Concise reports of original research in all areas of applied physics that justify rapid publication.
- At most 3000 words including figure and table captions; up to five figures; no section headings.
- The first paragraph should state the motivation, central result and conclusion in non-technical language.
- Judge whether the applied-physics significance and the novelty over prior work are explicit and justify rapid publication.
- Flag claims not supported by the figures, missing device/measurement details needed for reproducibility, and text that could be cut.
- AIP requires Author Declarations (conflict of interest, CRediT contributions) and a Data Availability statement.`,
  sources: ['https://pubs.aip.org/pages/author-instructions'],
  options: ['removeHeadings'],
  render: (d, o) => renderRevtex(d, o, 'apl', 'aip', (b, n) => (o.removeHeadings ? commentOutHeadings(b, n, 'Applied Physics Letters') : b)),
  skeleton: AIP_SKELETON,
  check: (ctx) => {
    const s = ctx.stats;
    const words = s.text + s.captions;
    const out: Check[] = [...commonChecks(ctx), ...aipChecks(ctx)];
    out.push(
      words > 3000
        ? { level: 'error', message: `Text and captions ≈ ${words} words; APL limit 3000 (longer papers are normally rejected).` }
        : { level: 'ok', message: `Text and captions ≈ ${words} words (limit 3000).` },
    );
    out.push(
      s.figures > 5
        ? { level: 'warning', message: `${s.figures} figures; APL encourages up to five.` }
        : { level: 'ok', message: `${s.figures} figures (up to five encouraged).` },
    );
    const contentHeadings = ctx.headings.filter((h) => !STATEMENT_HEADING.test(h) && !/author\s+declaration/i.test(h));
    if (contentHeadings.length && !ctx.options.removeHeadings) {
      out.push({ level: 'warning', message: `${contentHeadings.length} section headings; section headings aren't permitted in APL Letters. You can use the "Remove section headings" option.` });
    }
    return out;
  },
};

const apr: JournalProfile = {
  id: 'apr',
  name: 'Applied Physics Reviews',
  publisher: 'AIP',
  articleType: 'Original Research',
  suffix: 'apr',
  reviewFocus: `Applied Physics Reviews (AIP), Original Research article: "an important and novel research study of high quality and general interest to the applied physics community".
- The bar is high (a high-impact journal); judge whether the knowledge gap, the novelty and the importance are stated clearly and are convincing for a broad applied-physics readership.
- The first paragraph should state the motivation, central result and conclusion in non-technical language.
- Flag overstated or unsupported claims, missing methods or reproducibility details, and weak comparison with the state of the art.
- AIP requires Author Declarations (conflict of interest, CRediT contributions) and a Data Availability statement.`,
  sources: ['https://pubs.aip.org/aip/apr/pages/about', 'https://pubs.aip.org/pages/author-instructions'],
  options: [],
  skeleton: AIP_SKELETON,
  render: (d, o) => {
    const r = renderRevtex(d, o, 'jap', 'aip', undefined, {
      family: 'aip',
      journal: 'Applied Physics Reviews',
      url: 'pubs.aip.org/aip/are',
      tag: 'Article',
    });
    if (!o.journalLook) r.notes.push('REVTeX has no Applied Physics Reviews option, so the general AIP (Journal of Applied Physics) style is used; AIP typesets accepted papers in its own style anyway.');
    return r;
  },
  check: (ctx) => [
    ...commonChecks(ctx),
    ...aipChecks(ctx),
    { level: 'info', message: 'No length limit. A cover letter is required: the knowledge gap, novelty, importance, appeal to the broad readership and a list of your related work.' },
    { level: 'info', message: 'Most APR Review articles are invited; an unsolicited review needs an editorial summary form first.' },
  ],
};

// --- ACS: The Journal of Physical Chemistry Letters / C, ACS AMI, Chem. Mater. ---------

const METHODS_HEADING = /method|experimental|computational|theory|yöntem/i;

const jpcl: JournalProfile = {
  id: 'jpcl',
  name: 'The Journal of Physical Chemistry Letters',
  publisher: 'ACS',
  articleType: 'Letter',
  suffix: 'jpcl',
  reviewFocus: `The Journal of Physical Chemistry Letters (ACS), Letter. Reports of "a significant scientific advance and/or physical insight such that rapid publication is essential".
- Abstract 100-150 words, self-contained, no references. Preferred length 1500-4000 words with 3-5 figures, schemes and illustrations in total.
- The introduction is one to two paragraphs without a heading; the main text has no section headings, with "Experimental Methods" at the end.
- Essentially data reports, device performance evaluations and literature reviews are in general not suitable; theory papers must give significant new physical insight or a new method of general interest. Judge the urgency and physical insight explicitly.
- Avoid "first", "novel", "facile", "one-pot" in the title; flag overstated or unsupported claims.`,
  sources: ['https://researcher-resources.acs.org/publish/author_guidelines?coden=jpclcd'],
  options: ['tocImage', 'removeHeadings'],
  skeleton: unheadedIntroSkeleton('JPC Letters', 'Experimental Methods'),
  render: (d, o) =>
    renderAchemso(
      d,
      o,
      'jpclcd',
      'letter',
      (b, n) => (o.removeHeadings ? commentOutHeadings(b, n, 'JPC Letters', METHODS_HEADING) : b),
      d.keywords,
    ),
  check: (ctx) => {
    const s = ctx.stats;
    const words = s.text + s.captions;
    const out = [...commonChecks(ctx), limitCheck(ctx.abstractWords, 150, 'Abstract')];
    out.push(
      words > 4000
        ? { level: 'warning', message: `Text ≈ ${words} words; JPC Letters' preferred maximum is 4000 (1500–4000).` }
        : words < 1500
          ? { level: 'info', message: `Text ≈ ${words} words; the preferred range is 1500–4000.` }
          : { level: 'ok', message: `Text ≈ ${words} words (preferred 1500–4000).` },
    );
    out.push(
      s.figures > 5
        ? { level: 'warning', message: `${s.figures} figures; JPC Letters prefers 3–5 figures, schemes and illustrations in total.` }
        : { level: 'ok', message: `${s.figures} figures (3–5 preferred, including schemes).` },
    );
    const contentHeadings = ctx.headings.filter((h) => !STATEMENT_HEADING.test(h) && !METHODS_HEADING.test(h));
    if (contentHeadings.length && !ctx.options.removeHeadings) {
      out.push({ level: 'warning', message: `${contentHeadings.length} section headings; JPC Letters' main text has no headings except "Experimental Methods" at the end. You can use the "Remove section headings" option.` });
    }
    out.push(tocCheck(ctx, true, 'JPC Letters', '3.25 × 1.75 in (8.25 × 4.45 cm)'), figureNotesAcs(), ACS_COI);
    return out;
  },
};

/** Expected section order for ACS full articles: returns warnings for missing sections. */
function sectionPresence(ctx: CheckContext, journal: string, wanted: [RegExp, string][]): Check[] {
  return wanted.map(([re, name]) =>
    hasHeading(ctx, re) ? { level: 'ok', message: `"${name}" section present.` } : { level: 'warning', message: `No "${name}" section found (${journal} expects one).` },
  );
}

const jpcc: JournalProfile = {
  id: 'jpcc',
  name: 'The Journal of Physical Chemistry C',
  publisher: 'ACS',
  articleType: 'Article',
  suffix: 'jpcc',
  reviewFocus: `The Journal of Physical Chemistry C (ACS), Article. Energy conversion and storage, optical and electronic devices, interfaces, nanomaterials and hard matter.
- Articles "should report original research having significant new physical insight that is expected to have a definable impact" on physical chemistry; judge whether the physical insight (not just new data) is clear.
- Abstract one paragraph of 100-200 words, no references, no figure or equation references, abbreviations defined.
- Labeled sections: Introduction, Methods (Experimental/Computational Details/Theory), Results and Discussion, Conclusions.
- Methods must give enough detail for reproducibility; flag overstated claims and conclusions not supported by the data.`,
  sources: ['https://researcher-resources.acs.org/publish/author_guidelines?coden=jpccck'],
  options: ['tocImage'],
  render: (d, o) => renderAchemso(d, o, 'jpccck', 'article', (b) => b, d.keywords),
  skeleton: [sec('Introduction'), sec('Methods'), sec('Results and Discussion'), sec('Conclusions')],
  check: (ctx) => {
    const out = [...commonChecks(ctx)];
    const a = ctx.abstractWords;
    out.push(
      a > 200 || a < 100
        ? { level: 'warning', message: `Abstract is ${a} words; JPC C asks for 100–200 words.` }
        : { level: 'ok', message: `Abstract is ${a} words (100–200).` },
    );
    out.push(
      ...sectionPresence(ctx, 'JPC C', [
        [/introduction|giriş/i, 'Introduction'],
        [METHODS_HEADING, 'Methods / Experimental / Computational Details'],
        [/results|discussion|sonuç|tartışma/i, 'Results and Discussion'],
        [/conclusion|sonuç/i, 'Conclusions'],
      ]),
    );
    out.push(tocCheck(ctx, true, 'JPC C'), figureNotesAcs(), ACS_COI);
    out.push({ level: 'info', message: 'No length limit. The cover letter must name the journal part and section (e.g. "Part C, C1") and explain the new physical insight.' });
    return out;
  },
};

const acsAmi: JournalProfile = {
  id: 'acs-ami',
  name: 'ACS Applied Materials & Interfaces',
  publisher: 'ACS',
  articleType: 'Research Article',
  suffix: 'acsami',
  reviewFocus: `ACS Applied Materials & Interfaces (ACS), Article. Applied research on materials and interfaces with a clear application.
- Abstract at most 300 words, summarising the significant results and conclusions.
- The Introduction is a separate section and must state the motivation and the application relevance; Results and Discussion should connect back to that application.
- Manuscripts that essentially report data or applications of data are in general not suitable; judge whether the application and its advance over prior work are explicit.
- For devices: the number of devices tested and average/typical versus best-case results must be stated. Figure captions should stand alone (error-bar statistics, sample, technique, scale).
- Flag overstated claims and missing experimental details.`,
  sources: ['https://researcher-resources.acs.org/publish/author_guidelines?coden=aamick'],
  options: ['tocImage'],
  render: (d, o) => renderAchemso(d, o, 'aamick', 'article', (b) => b, d.keywords),
  skeleton: ACS_SKELETON,
  check: (ctx) => {
    const out = [...commonChecks(ctx), limitCheck(ctx.abstractWords, 300, 'Abstract')];
    out.push(
      ...sectionPresence(ctx, 'ACS AMI', [
        [/introduction|giriş/i, 'Introduction'],
        [/results|discussion|sonuç|tartışma/i, 'Results and Discussion'],
        [METHODS_HEADING, 'Experimental Section'],
      ]),
    );
    out.push(tocCheck(ctx, true, 'ACS AMI'), figureNotesAcs(), ACS_COI);
    out.push({ level: 'info', message: 'For devices, state how many were tested and give average, typical and best-case results separately. The cover letter must say which application the work addresses.' });
    return out;
  },
};

const chemMater: JournalProfile = {
  id: 'chem-mater',
  name: 'Chemistry of Materials',
  publisher: 'ACS',
  articleType: 'Article',
  suffix: 'chemmater',
  reviewFocus: `Chemistry of Materials (ACS), Article. Fundamental research at the interface of chemistry, chemical engineering and materials science; chemistry must be central.
- Papers "must describe a significant advance compared with prior work" and be original, significant and complete, with a detailed experimental section. Judge the materials-chemistry advance explicitly.
- Section order: Introduction, Experimental Section, Results, Discussion (may be combined), Conclusions.
- Device papers must state the number of devices and the range of results; a single best result is not accepted.
- Minimise tabular material; include only data and graphics integral to the discussion. Flag overstated or unsupported claims.`,
  sources: ['https://researcher-resources.acs.org/publish/author_guidelines?coden=cmatex'],
  options: ['tocImage'],
  render: (d, o) => renderAchemso(d, o, 'cmatex', 'article', (b) => b, d.keywords),
  skeleton: ACS_SKELETON,
  check: (ctx) => {
    const out = [...commonChecks(ctx), { level: 'ok' as const, message: `Abstract is ${ctx.abstractWords} words.` }];
    const text = ctx.headings.filter((h) => !STATEMENT_HEADING.test(h));
    const exp = text.findIndex((h) => METHODS_HEADING.test(h));
    const res = text.findIndex((h) => /results|discussion|sonuç|tartışma/i.test(h));
    if (exp < 0) out.push({ level: 'warning', message: 'No "Experimental Section" found; Chemistry of Materials requires a detailed one.' });
    else if (res >= 0 && exp > res) {
      out.push({ level: 'warning', message: `"${text[exp]}" comes after "${text[res]}"; Chemistry of Materials puts the Experimental Section before the Results.` });
    } else out.push({ level: 'ok', message: `"${text[exp]}" comes before the results.` });
    if (!hasHeading(ctx, /conclusion|sonuç/i)) out.push({ level: 'warning', message: 'No "Conclusions" section found.' });
    out.push(tocCheck(ctx, true, 'Chemistry of Materials'), figureNotesAcs(), ACS_COI);
    out.push({ level: 'info', message: 'Device papers: state the number of devices and the range of results; a single best result isn\'t accepted.' });
    return out;
  },
};

// --- RSC: Nanoscale, J. Mater. Chem. A / C, PCCP (article layout + rsc.bst) -------------

/**
 * RSC's LaTeX template isn't on CTAN, and using it is optional: RSC typesets every accepted paper
 * in its house style. So the output is a clean single-column article with RSC's numbered
 * superscript references and the statement sections RSC requires.
 */
function renderRsc(d: Draft, o: ConvertOptions, journal: string): { tex: string; notes: string[] } {
  if (o.journalLook) {
    const notes: string[] = [];
    if (d.keywords.length) notes.push('Removed keywords: RSC articles don\'t print keywords.');
    return renderLook(d, o, { family: 'rsc', journal }, d.body, notes);
  }
  const notes: string[] = [
    `RSC's own LaTeX template isn't available to Tectonic and is optional for ${journal}; a plain article layout with the RSC reference style (rsc.bst) is used. RSC wants the LaTeX sources plus a PDF of the manuscript.`,
  ];
  const affIds = d.affiliations.map((_, i) => String.fromCharCode(97 + (i % 26)));
  const authors = d.authors
    .map((a) => {
      const ids = a.affiliations.map((i) => affIds[i]).join(',');
      const thanks = a.corresponding && a.email ? `\\thanks{Corresponding author: \\texttt{${a.email}}}` : '';
      return `\\author[${ids}]{${a.name}${thanks}}`;
    })
    .join('\n');
  const affs = d.affiliations.map((a, i) => `\\affil[${affIds[i]}]{${a}}`).join('\n');
  const statements: string[] = [];
  const has = (re: RegExp) => findCommands(maskComments(d.body), ['section']).some((c) => re.test(c.arg));
  if (!has(/author\s+contrib/i)) {
    statements.push('\\section*{Author contributions}\n% [SynTeX] Strongly encouraged by RSC; CRediT roles are recommended.\n[Author contributions to be added.]');
  }
  if (!has(/conflict|competing/i)) {
    statements.push('\\section*{Conflicts of interest}\n% [SynTeX] Required by RSC. If there are none, write: There are no conflicts to declare.\n[Conflicts of interest statement to be added.]');
    notes.push('Added a "Conflicts of interest" section with a placeholder; RSC requires this statement in every manuscript.');
  }
  if (!has(/data\s+availab|veri\s+eri[sş]/i)) {
    statements.push('\\section*{Data availability}\n% [SynTeX] Required by RSC: where the data, code or software supporting the results can be found.\n[Data availability statement to be added.]');
    notes.push('Added a "Data availability" section with a placeholder; RSC requires a data availability statement.');
  }
  let esi = '';
  if (d.supportingInfo) {
    esi = `\n% [SynTeX] Electronic supplementary information (ESI); upload it as a separate file:\n${d.supportingInfo
      .split('\n')
      .map((l) => `% ${l}`)
      .join('\n')}\n`;
    notes.push('Moved the Supporting Information to the end as comments; RSC wants the ESI as a separate file.');
  }
  if (d.keywords.length) notes.push('Removed keywords: RSC articles don\'t print keywords.');
  const pk = [{ name: 'natbib', options: 'numbers,super,sort&compress' }, ...(d.packages.some((p) => p.name === 'geometry') ? [] : [{ name: 'geometry', options: 'margin=2.5cm' }])];
  const draft = { ...d, packages: [...d.packages.filter((p) => p.name !== 'natbib' && p.name !== 'cite'), ...pk] };
  const tex = `\\documentclass[10pt]{article}

${preamble(draft, [], notes, o)}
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

${d.body}

${statements.join('\n\n')}
${d.acknowledgments ? `\n\\section*{Acknowledgements}\n${d.acknowledgments}\n` : ''}${esi}
${d.bibFiles.length ? `\\bibliographystyle{rsc}\n${bibliography(d)}` : ''}
${d.backMatter}
\\end{document}
`;
  return { tex: tidy(tex) + '\n', notes };
}

function rscChecks(ctx: CheckContext): Check[] {
  const out: Check[] = [];
  const a = ctx.abstractWords;
  out.push(
    a > 250 || a < 50
      ? { level: 'warning', message: `Abstract is ${a} words; RSC asks for a single paragraph of around 50–250 words.` }
      : { level: 'ok', message: `Abstract is ${a} words (around 50–250).` },
  );
  out.push(
    hasHeading(ctx, /conflict|competing/i)
      ? { level: 'ok', message: 'Conflicts of interest statement present.' }
      : { level: 'warning', message: 'No "Conflicts of interest" section; RSC requires one ("There are no conflicts to declare" if none). A placeholder will be added.' },
  );
  out.push(
    hasHeading(ctx, /data\s+availab|veri\s+eri[sş]/i)
      ? { level: 'ok', message: 'Data availability statement present.' }
      : { level: 'warning', message: 'No "Data availability" section; RSC requires a data availability statement. A placeholder will be added.' },
  );
  if (!hasHeading(ctx, /author\s+contrib/i)) out.push({ level: 'info', message: 'RSC strongly encourages an "Author contributions" section (CRediT roles).' });
  if (!hasHeading(ctx, /experimental|method|yöntem/i)) out.push({ level: 'warning', message: 'No "Experimental" section found; RSC wants enough detail for a skilled researcher to repeat the work.' });
  if (!hasHeading(ctx, /conclusion|sonuç/i)) out.push({ level: 'warning', message: 'No "Conclusions" section found.' });
  out.push({
    level: 'info',
    message: 'A table of contents entry is required at revision: a graphic of at most 8 cm × 4 cm (TIFF, ≥600 dpi) and 1–2 sentences of at most 250 characters, not repeating the title or abstract.',
  });
  return out;
}

const RSC_COMMON = `- Abstract: a single paragraph of around 50-250 words that states the main objectives and results and emphasises (without overstating) why they matter compared with other work in the field.
- The Conclusions should interpret the key results and highlight novelty and significance, not repeat the abstract.
- The Experimental section must allow a skilled researcher to repeat the work.
- RSC requires a Conflicts of interest statement and a Data availability statement.`;

function rscProfile(id: string, name: string, suffix: string, guide: string, focus: string): JournalProfile {
  return {
    id,
    name,
    publisher: 'RSC',
    articleType: 'Full paper',
    suffix,
    reviewFocus: `${name} (Royal Society of Chemistry), Full paper.\n${focus}\n${RSC_COMMON}`,
    sources: [`https://www.rsc.org/publishing/publish-with-us/publish-a-journal-article/${guide}`],
    options: [],
    render: (d, o) => renderRsc(d, o, name),
    skeleton: RSC_SKELETON,
    check: (ctx) => [...commonChecks(ctx), ...rscChecks(ctx), { level: 'info', message: 'Full papers have no length limit.' }],
  };
}

const nanoscale = rscProfile(
  'nanoscale',
  'Nanoscale',
  'nanoscale',
  'nanoscale',
  `Experimental and theoretical work across nanoscience and nanotechnology, fundamental and applied.
- Research must be of broad interest to the nanoscience community, with implications that extend beyond a narrowly defined subfield; judge whether the manuscript argues this explicitly and positions the work against the state of the art.
- Full papers need the same significance as Communications but a more comprehensive account (mechanism, theory, broader validation).`,
);

const jmca = rscProfile(
  'jmca',
  'Journal of Materials Chemistry A',
  'jmca',
  'journal-of-materials-chemistry-a',
  `Materials with applications in energy and sustainability.
- Judge whether the materials-chemistry advance and its relevance to energy or sustainability applications are clear and supported.
- For solar conversion devices: machine-readable J-V and EQE data, full error analysis with standard deviations, number and batches of devices, AM 1.5G conditions, active and mask area, and integrated EQE current compared with the J-V current.`,
);

const jmcc = rscProfile(
  'jmcc',
  'Journal of Materials Chemistry C',
  'jmcc',
  'journal-of-materials-chemistry-c',
  `Materials with applications in optical, magnetic and electronic devices.
- Judge whether the materials-chemistry advance and the link to device-relevant properties are clear and supported by the data.
- Device results should report the number of devices and statistics, not only the best device.`,
);

const pccp = rscProfile(
  'pccp',
  'Physical Chemistry Chemical Physics',
  'pccp',
  'pccp',
  `Physical chemistry, chemical physics and biophysical chemistry.
- Full papers "must demonstrate significant new insight into physical chemistry"; this is the prime criterion for reviewers and editors, so judge it explicitly.
- The Introduction should briefly set the context and state the motivation for the study.`,
);

// --- Elsevier: Carbon (elsarticle) ----------------------------------------------------

const HIGHLIGHTS = `\\begin{highlights}
% [SynTeX] 3-5 bullet points, at most 85 characters each (including spaces)
\\item Highlight 1 to be added
\\item Highlight 2 to be added
\\item Highlight 3 to be added
\\end{highlights}
`;

const carbon: JournalProfile = {
  id: 'carbon',
  name: 'Carbon',
  publisher: 'Elsevier',
  articleType: 'Research paper',
  suffix: 'carbon',
  reviewFocus: `Carbon (Elsevier), Research paper. Carbon materials: graphene and 2D carbons, nanotubes, fullerenes, porous and activated carbons, carbon fibres and composites, diamond and amorphous carbon, and their structure, properties and applications.
- Judge whether the carbon-materials science (structure-property relationships, mechanisms) is central rather than a routine application, and whether novelty over prior carbon literature is clear.
- The abstract (about 250 words) must be self-contained, with abbreviations defined.
- Flag overstated claims, missing characterisation (e.g. Raman, XPS, microscopy) needed to support structural claims, and missing experimental details.
- Elsevier asks for Highlights, a Declaration of competing interest, a CRediT authorship statement and a data availability statement.`,
  sources: ['https://www.sciencedirect.com/journal/carbon/publish/guide-for-authors'],
  options: ['tocImage'],
  skeleton: ELSEVIER_SKELETON,
  render: (d, o) => {
    const notes: string[] = [];
    const labels = d.affiliations.map((_, i) => String(i + 1));
    const authors = d.authors
      .map((a) => {
        const ids = a.affiliations.map((i) => labels[i]).join(',');
        const cor = a.corresponding && a.email ? '\\corref{cor1}' : '';
        return `\\author${ids ? `[${ids}]` : ''}{${a.name}${cor}}${a.corresponding && a.email ? `\n\\ead{${a.email}}` : ''}`;
      })
      .join('\n');
    const hasCor = d.authors.some((a) => a.corresponding && a.email);
    const affs = d.affiliations.map((a, i) => `\\address[${labels[i]}]{${a}}`).join('\n');
    const ga = o.tocImage
      ? `\\begin{graphicalabstract}\n\\includegraphics[width=\\linewidth]{${o.tocImage}}\n\\end{graphicalabstract}\n\n`
      : '';
    if (!o.tocImage && !o.journalLook) notes.push('No graphical abstract selected; Carbon asks for one (choose an image above or upload it separately).');
    if (!o.journalLook) notes.push('Added placeholder Highlights: write 3–5 bullet points of at most 85 characters each.');
    let supp = '';
    if (d.supportingInfo) {
      supp = `\n\\appendix\n\\section{Supplementary data}\n${d.supportingInfo}\n`;
      notes.push('Put the Supporting Information in an appendix; Elsevier also accepts it as a separate "Supplementary material" file.');
    }
    const draft = { ...d, packages: d.packages.filter((p) => p.name !== 'natbib' && p.name !== 'geometry' && p.name !== 'cite') };
    const look: Look = { family: 'elsevier', journal: 'Carbon', url: 'www.elsevier.com/locate/carbon' };
    const runningAuthor = elsevierRunningAuthor(d.authors.map((a) => a.name));
    const tex = `\\documentclass[${o.journalLook ? 'final,5p,twocolumn' : 'preprint,12pt'}]{elsarticle}

${o.journalLook ? preamble(draft, ['authblk', 'caption', 'fancyhdr', 'titlesec'], notes, { ...o, timesFont: true }, 'charis') : preamble(draft, ['authblk'], notes, o)}
\\biboptions{numbers,sort&compress}
${o.journalLook ? `${elsevierLookBlock(look, runningAuthor)}\n` : ''}
\\journal{Carbon}

\\begin{document}

\\begin{frontmatter}

\\title{${d.title}}

${authors}
${hasCor ? '\\cortext[cor1]{Corresponding author}\n' : ''}${affs}

\\begin{abstract}
${d.abstract}
\\end{abstract}

${o.journalLook ? '' : `${ga}${HIGHLIGHTS}`}${d.keywords.length ? `\n\\begin{keyword}\n${d.keywords.join(' \\sep ')}\n\\end{keyword}\n` : ''}
\\end{frontmatter}

${o.journalLook ? columnFloats(d.body, notes) : d.body}
${d.acknowledgments ? `\n\\section*{Acknowledgements}\n${d.acknowledgments}\n` : ''}${supp}
${d.bibFiles.length ? `\\bibliographystyle{elsarticle-num}\n${bibliography(d)}` : ''}
${d.backMatter}
\\end{document}
`;
    if (o.journalLook) notes.push(lookNote(look));
    return { tex: tidy(tex) + '\n', notes };
  },
  check: (ctx) => {
    const out: Check[] = [...commonChecks(ctx), limitCheck(ctx.abstractWords, 250, 'Abstract', false)];
    const k = ctx.draft.keywords.length;
    out.push(
      k === 0
        ? { level: 'warning', message: 'No keywords; Elsevier journals ask for keywords after the abstract.' }
        : { level: 'ok', message: `${k} keywords.` },
    );
    out.push(
      hasHeading(ctx, /competing|conflict|declaration/i)
        ? { level: 'ok', message: 'Declaration of competing interest present.' }
        : { level: 'warning', message: 'No "Declaration of competing interest" section; Elsevier requires one.' },
    );
    if (!hasHeading(ctx, /credit|author\s+contrib/i)) out.push({ level: 'warning', message: 'No CRediT authorship contribution statement found; Elsevier asks for one.' });
    if (!hasHeading(ctx, /data\s+availab|veri\s+eri[sş]/i)) out.push({ level: 'info', message: 'No data availability statement found; Elsevier asks you to state where the data can be found.' });
    out.push({ level: 'info', message: 'Highlights (3–5 bullets, max. 85 characters each) and a graphical abstract are submitted with the manuscript. The official Carbon guide couldn\'t be read automatically; check the limits there before submitting.' });
    return out;
  },
};

// --- General draft (article + authblk) ---------------------------------------------

/**
 * Two columns: article's \maketitle already spans both columns; the abstract and keywords are
 * stored and added below the title block, so they span both columns too.
 */
const TWO_COLUMN_FRONT = String.raw`% Title, abstract and keywords across both columns
\providecommand{\keywords}[1]{}
\renewcommand{\keywords}[1]{\gdef\SynKeywords{#1}}
\let\SynKeywords\@empty
\let\SynAbstract\@empty
\RenewDocumentEnvironment{abstract}{+b}{\gdef\SynAbstract{#1}}{}
\g@addto@macro\@maketitle{%
  \ifx\SynAbstract\@empty\else
    \begin{center}\begin{minipage}{0.9\textwidth}\small
      \noindent\textbf{\abstractname.}\enspace\SynAbstract
      \ifx\SynKeywords\@empty\else\par\smallskip\noindent\textbf{Keywords:}\enspace\SynKeywords\fi
    \end{minipage}\end{center}
  \fi
  \vspace{1em}}`;

const CITE_NATBIB: Record<NonNullable<ConvertOptions['citeStyle']>, string> = {
  numbers: 'numbers,square,sort&compress',
  super: 'super,sort&compress',
  authoryear: 'authoryear,round',
};

/** Replaces or adds the paper size in geometry options. */
function withPaper(geometryOptions: string, paper: ConvertOptions['paper']): string {
  if (!paper) return geometryOptions;
  const rest = geometryOptions.split(',').map((s) => s.trim()).filter((s) => s && !/^(a4|letter)paper$/.test(s));
  return [`${paper}paper`, ...rest].join(',');
}

const draftArticle: JournalProfile = {
  id: 'draft',
  name: 'General draft',
  publisher: 'article',
  articleType: 'Journal-independent',
  suffix: 'draft',
  reviewFocus: `General physics/nanoscience journal article draft. Assess clarity of the abstract and introduction, whether the novelty is stated, whether claims are supported by the results, reproducibility of methods, and consistency of terminology, notation and figure references.`,
  sources: [],
  options: [...DRAFT_LAYOUT_OPTIONS],
  skeleton: DEFAULT_SKELETON,
  render: (d, o) => {
    const notes: string[] = [];
    const two = o.columns === 'two';
    const affIds = d.affiliations.map((_, i) => i + 1);
    const authors = d.authors
      .map((a) => {
        const ids = a.affiliations.map((i) => affIds[i]).join(',');
        const thanks = a.corresponding && a.email ? `\\thanks{Corresponding author: \\texttt{${a.email}}}` : '';
        return `\\author[${ids}]{${a.name}${thanks}}`;
      })
      .join('\n');
    const affs = d.affiliations.map((a, i) => `\\affil[${affIds[i]}]{${a}}`).join('\n');

    // Packages the options decide replace the draft's own
    const replaced = new Set<string>();
    if (o.citeStyle) replaced.add('natbib').add('cite');
    if (o.lineSpacing) replaced.add('setspace').add('doublespace');
    if (o.lineNumbers !== undefined) replaced.add('lineno');
    const own = d.packages.filter((p) => !replaced.has(p.name));
    let extraPreamble = d.extraPreamble;
    if (o.lineSpacing) extraPreamble = extraPreamble.replace(/\\(singlespacing|onehalfspacing|doublespacing)\b|\\setstretch\s*\{[^}]*\}/g, '');
    if (o.lineNumbers !== undefined) extraPreamble = extraPreamble.replace(/\\(linenumbers|nolinenumbers)\b/g, '');
    extraPreamble = tidy(extraPreamble);
    const natbib = own.find((p) => p.name === 'natbib') ?? { name: 'natbib', options: o.citeStyle ? CITE_NATBIB[o.citeStyle] : 'numbers' };
    const userGeo = own.find((p) => p.name === 'geometry');
    const geometry = { name: 'geometry', options: withPaper(userGeo?.options ?? (two ? 'margin=2cm' : 'margin=2.5cm'), o.paper) };
    const packages = [
      ...own.filter((p) => p.name !== 'natbib' && p.name !== 'geometry'),
      natbib,
      geometry,
    ];
    // Keep the draft's own package order where it had them
    packages.sort((a, b) => {
      const ia = d.packages.findIndex((p) => p.name === a.name);
      const ib = d.packages.findIndex((p) => p.name === b.name);
      return (ia < 0 ? 1e9 : ia) - (ib < 0 ? 1e9 : ib);
    });

    const layout: string[] = [];
    if (o.lineSpacing === 'onehalf') layout.push('\\usepackage{setspace}', '\\onehalfspacing');
    if (o.lineSpacing === 'double') layout.push('\\usepackage{setspace}', '\\doublespacing');
    if (o.lineNumbers) layout.push(two ? '\\usepackage[switch]{lineno}' : '\\usepackage{lineno}', '\\linenumbers');
    if (two) layout.push(TWO_COLUMN_FRONT);
    const layoutBlock = layout.length ? `${LAYOUT_BEGIN}\n\\makeatletter\n${layout.join('\n')}\n\\makeatother\n${LAYOUT_END}` : '';

    const classOptions = [`${o.fontSize ?? 11}pt`, ...(two ? ['twocolumn'] : [])].join(',');
    const numeric = !/authoryear/.test(natbib.options ?? '');
    const bibStyle = numeric && o.refOrder === 'citation' ? 'unsrtnat' : 'plainnat';
    const body = two ? columnFloats(d.body, notes) : d.body;

    if (o.citeStyle === 'super') notes.push('Superscript citations: put \\cite after the punctuation (e.g. "…as shown,\\cite{key}") so the number sits right.');
    if (o.citeStyle === 'authoryear') notes.push('Author–year citations: \\cite gives "Smith et al. (2020)"; use \\citep for "(Smith et al., 2020)".');
    if (o.citeStyle && !d.bibFiles.length) notes.push('The draft has no .bib bibliography, so the citation style has no effect.');
    if (two) notes.push('Two columns: the title, abstract and keywords span both columns. Use figure* or table* for floats that should be full width.');
    if (o.lineNumbers) notes.push('Line numbers in the margin (lineno). Lines inside some display equations aren\'t numbered.');

    const keywordsLine = d.keywords.length ? (two ? '' : `\n\\noindent\\textbf{Keywords:} ${d.keywords.join('; ')}\n`) : '';
    const abstract = `\\begin{abstract}\n${d.abstract}\n\\end{abstract}`;
    const front = two ? `${abstract}\n\n\\maketitle` : `\\maketitle\n\n${abstract}`;

    const tex = `\\documentclass[${classOptions}]{article}

${preamble({ ...d, packages, extraPreamble }, [], notes, o)}
\\usepackage{authblk}
${layoutBlock}

\\title{${d.title}}
${authors}
${affs}
\\date{}
${two && d.keywords.length ? `\\keywords{${d.keywords.join('; ')}}` : ''}

\\begin{document}
${front}
${keywordsLine}
${body}
${d.acknowledgments ? `\n\\section*{Acknowledgments}\n${d.acknowledgments}\n` : ''}${d.supportingInfo ? `\n\\section*{Supporting Information}\n${d.supportingInfo}\n` : ''}
${d.bibFiles.length ? `\\bibliographystyle{${bibStyle}}\n${bibliography(d)}` : ''}
${d.backMatter}
\\end{document}
`;
    return { tex: tidy(tex) + '\n', notes };
  },
  check: (ctx) => commonChecks(ctx),
};

const ALL_JOURNALS: JournalProfile[] = [
  prb,
  prbLetter,
  prl,
  apl,
  apr,
  acsNano,
  nanoLetters,
  jpcl,
  jpcc,
  acsAmi,
  chemMater,
  nanoscale,
  jmca,
  jmcc,
  pccp,
  carbon,
  draftArticle,
];

/** Every journal except the general draft offers the journal look. */
export const JOURNALS: JournalProfile[] = ALL_JOURNALS.map((j) =>
  j.publisher === 'article' ? j : { ...j, options: [...j.options, 'journalLook'] },
);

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
