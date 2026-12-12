import {
  findCommands,
  findEnvs,
  groupEnd,
  maskComments,
  oneLine,
  removeSpans,
  tidy,
  type Cmd,
} from './latex.ts';

export interface Author {
  name: string;
  /** Draft.affiliations dizisindeki sıra numaraları */
  affiliations: number[];
  email?: string;
  corresponding: boolean;
}

export interface Package {
  name: string;
  options?: string;
}

/**
 * Taslağın dergiden bağımsız ara yapısı. Her dergi şablonu bu yapıdan üretilir.
 */
export interface Draft {
  sourceClass: string;
  title: string;
  authors: Author[];
  affiliations: string[];
  abstract: string;
  keywords: string[];
  packages: Package[];
  /** Önsözdeki diğer satırlar (\newcommand vb.), olduğu gibi taşınır. */
  extraPreamble: string;
  body: string;
  /** \bibliography'den sonraki kısım (ekler vb.) */
  backMatter: string;
  acknowledgments: string;
  supportingInfo: string;
  tocEntry: string;
  bibFiles: string[];
  /** Ayrıştırma sırasında fark edilen sorunlar */
  notes: string[];
}

const META_CMDS = ['title', 'author', 'affiliation', 'affil', 'alsoaffiliation', 'email', 'keywords', 'date', 'thanks'];
const EMAIL_RE = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/;

export function parseDraft(text: string): Draft {
  const m = maskComments(text);
  const notes: string[] = [];
  const bd = m.indexOf('\\begin{document}');
  const ed = m.lastIndexOf('\\end{document}');
  if (bd < 0 || ed < 0) throw new Error('Ana dosyada \\begin{document} … \\end{document} bulunamadı');
  const docStart = bd + '\\begin{document}'.length;

  // --- Önsöz -------------------------------------------------------------
  const preamble = m.slice(0, bd);
  const cls = /\\documentclass\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/.exec(preamble);
  const sourceClass = cls?.[1].trim() ?? 'article';
  const preambleSpans: { start: number; end: number }[] = [];
  if (cls) preambleSpans.push({ start: cls.index, end: cls.index + cls[0].length });

  // Kodlama bloğu (\ifXeTeX … \fi) her şablonda yeniden üretilir.
  const enc = /\\ifXeTeX[\s\S]*?\\fi\b/.exec(preamble);
  if (enc && /fontspec|fontenc|inputenc/.test(enc[0])) preambleSpans.push({ start: enc.index, end: enc.index + enc[0].length });

  const packages: Package[] = [];
  for (const c of findCommands(preamble, ['usepackage', 'RequirePackage'])) {
    preambleSpans.push(c);
    if (enc && c.start >= enc.index && c.end <= enc.index + enc[0].length) continue;
    for (const name of c.arg.split(',').map((s) => s.trim()).filter(Boolean)) {
      packages.push({ name, options: c.opt?.trim() || undefined });
    }
  }

  // --- Ön bölüm (başlık, yazarlar, özet) ------------------------------------
  const firstSection = /\\(section|subsection|chapter)\*?\s*[{[]/.exec(m.slice(docStart, ed));
  const abstracts = findEnvs(m, 'abstract', docStart, ed);
  const tocs = findEnvs(m, 'tocentry', docStart, ed);
  let frontEnd = firstSection ? docStart + firstSection.index : docStart;
  if (!firstSection) {
    const ends = [...abstracts, ...tocs].map((e) => e.end);
    const mt = m.slice(docStart, ed).search(/\\maketitle\b/);
    if (mt >= 0) ends.push(docStart + mt + '\\maketitle'.length);
    frontEnd = Math.max(docStart, ...ends);
  }

  const metaCmds = [
    ...findCommands(m, META_CMDS, 0, bd),
    ...findCommands(m, META_CMDS, docStart, frontEnd),
  ].filter((c) => c.name !== 'thanks'); // \thanks yazar adının içinde ayrıca işlenir
  const docSpans: { start: number; end: number }[] = metaCmds.filter((c) => c.start >= docStart);
  for (const c of metaCmds) if (c.start < bd) preambleSpans.push(c);

  const title = oneLine(metaCmds.find((c) => c.name === 'title')?.arg ?? '');
  const keywordsCmd = metaCmds.find((c) => c.name === 'keywords');
  let keywords = keywordsCmd ? splitKeywords(keywordsCmd.arg) : [];

  const abstract = abstracts[0] ? tidy(abstracts[0].inner) : '';
  if (abstracts[0]) docSpans.push(abstracts[0]);
  if (abstracts.length > 1) notes.push('Birden fazla abstract ortamı var; yalnızca ilki kullanıldı.');
  const tocEntry = tocs[0] ? tidy(tocs[0].inner) : '';
  if (tocs[0]) docSpans.push(tocs[0]);

  const front = m.slice(docStart, frontEnd);
  for (const mt of front.matchAll(/\\maketitle\b/g)) {
    docSpans.push({ start: docStart + mt.index!, end: docStart + mt.index! + mt[0].length });
  }
  // "\noindent\textbf{Keywords:} a; b; c" satırı
  const kwLine = /^[^\n]*\\textbf\{\s*(?:Key\s*words?|Anahtar\s+[Kk]elimeler)\s*:?\s*\}\s*:?([^\n]*)$/im.exec(front);
  if (kwLine) {
    if (!keywords.length) keywords = splitKeywords(kwLine[1]);
    docSpans.push({ start: docStart + kwLine.index, end: docStart + kwLine.index + kwLine[0].length });
  }

  const { authors, affiliations } = parseAuthors(metaCmds, m, notes);

  // --- Gövde, kaynakça, teşekkür, ek bilgi --------------------------------
  const bibCmds = findCommands(m, ['bibliography', 'bibliographystyle'], frontEnd, ed);
  const bib = bibCmds.find((c) => c.name === 'bibliography');
  const bibFiles = bib
    ? bib.arg.split(',').map((s) => s.trim().replace(/\.bib$/, '')).filter(Boolean)
    : [];
  if (!bib) {
    if (/\\printbibliography/.test(m)) notes.push('biblatex (\\printbibliography) desteklenmiyor; BibTeX (\\bibliography{…}) kullan.');
    else if (/\\begin\{thebibliography\}/.test(m)) notes.push('Kaynakça elle yazılmış (thebibliography); olduğu gibi taşındı. Dergi stilleri için .bib dosyası önerilir.');
  }
  const bodyEnd = bib ? bib.start : ed;
  const bodySpans = [...docSpans.filter((s) => s.start >= frontEnd), ...bibCmds.filter((c) => c.name === 'bibliographystyle')];

  const extracted = (names: string[], headingRe: RegExp) => {
    for (const n of names) {
      const env = findEnvs(m, n, frontEnd, bodyEnd)[0];
      if (env) {
        bodySpans.push(env);
        return tidy(text.slice(env.innerStart, env.innerEnd));
      }
    }
    const re = new RegExp(`\\\\section\\*?\\s*\\{\\s*(?:${headingRe.source})\\s*\\}`, 'i');
    const h = re.exec(m.slice(frontEnd, bodyEnd));
    if (!h) return '';
    const start = frontEnd + h.index;
    const after = start + h[0].length;
    const next = m.slice(after, bodyEnd).search(/\\section\b|\\appendix\b|\\begin\{thebibliography\}/);
    const end = next >= 0 ? after + next : bodyEnd;
    bodySpans.push({ start, end });
    return tidy(text.slice(after, end));
  };
  const acknowledgments = extracted(['acknowledgments', 'acknowledgement', 'acknowledgements'], /Acknowledge?ments?|Teşekkür(?:ler)?/);
  const supportingInfo = extracted(['suppinfo'], /Supporting\s+Information|Supplementary\s+(?:Information|Material)|Supplemental\s+Material/);

  const body = tidy(removeSpans(text.slice(frontEnd, bodyEnd), bodySpans, frontEnd));
  const backMatter = bib ? tidy(removeSpans(text.slice(bib.end, ed), bibCmds, bib.end)) : '';

  // Önsözde kalan her şey (\newcommand, \graphicspath …)
  const extraPreamble = tidy(
    removeSpans(text.slice(0, bd), preambleSpans)
      .split('\n')
      // Paket satırları ve salt yorum satırları (ör. şablon açıklamaları) taşınmaz
      .filter((l) => !/^\s*\\(usepackage|RequirePackage)\b/.test(l) && !/^\s*%/.test(l))
      .join('\n'),
  );

  if (!title) notes.push('Başlık (\\title) bulunamadı.');
  if (!authors.length) notes.push('Yazar (\\author) bulunamadı.');
  if (!abstract) notes.push('Özet (abstract ortamı) bulunamadı.');

  return {
    sourceClass,
    title,
    authors,
    affiliations,
    abstract,
    keywords,
    packages,
    extraPreamble,
    body,
    backMatter,
    acknowledgments,
    supportingInfo,
    tocEntry,
    bibFiles,
    notes,
  };
}

function splitKeywords(s: string): string[] {
  return oneLine(s)
    .replace(/\.$/, '')
    .split(/\s*[;,]\s*/)
    .map((k) => k.trim())
    .filter(Boolean);
}

/** \thanks{…} gruplarını addan ayırır, içlerindeki e-posta ve kurum bilgisini döndürür. */
function splitThanks(s: string): { rest: string; emails: string[]; notes: string[] } {
  const emails: string[] = [];
  const notes: string[] = [];
  let rest = s;
  for (const c of findCommands(s, ['thanks']).reverse()) {
    let content = c.arg;
    const em = EMAIL_RE.exec(content);
    if (em) {
      emails.push(em[0]);
      content = content.replace(/\\(texttt|href|url)\s*(\{[^}]*\})?\s*\{[^}]*\}/g, ' ').replace(EMAIL_RE, ' ');
    }
    content = oneLine(content)
      .replace(/(Corresponding\s+author|Sorumlu\s+yazar|E-?mail|E-?posta)\s*:?/gi, '')
      .replace(/^[\s,;:.]+|[\s,;:]+$/g, '')
      .replace(/\.$/, '')
      .trim();
    if (content) notes.push(content);
    rest = rest.slice(0, c.start) + rest.slice(c.end);
  }
  return { rest, emails, notes: notes.reverse() };
}

function parseAuthors(cmds: Cmd[], _m: string, notes: string[]) {
  const affiliations: string[] = [];
  const affIndex = (text: string) => {
    const t = oneLine(text);
    let i = affiliations.findIndex((a) => a.toLowerCase() === t.toLowerCase());
    if (i < 0) i = affiliations.push(t) - 1;
    return i;
  };
  const authors: Author[] = [];
  const sorted = [...cmds].sort((a, b) => a.start - b.start);

  if (sorted.some((c) => c.name === 'affil')) {
    // authblk: \author[1,2]{Ad} \affil[1]{Kurum}
    const affById = new Map<string, number>();
    for (const c of sorted.filter((c) => c.name === 'affil')) {
      affById.set((c.opt ?? '').trim(), affIndex(c.arg));
    }
    for (const c of sorted.filter((c) => c.name === 'author')) {
      const { rest, emails } = splitThanks(c.arg);
      const ids = (c.opt ?? '').split(',').map((s) => s.trim()).filter(Boolean);
      const affs = ids.map((id) => affById.get(id)).filter((x): x is number => x !== undefined);
      if (!ids.length && affById.has('')) affs.push(affById.get('')!);
      authors.push({ name: oneLine(rest), affiliations: affs, email: emails[0], corresponding: emails.length > 0 });
    }
  } else if (sorted.some((c) => c.name === 'affiliation')) {
    // REVTeX / achemso: \author{Ad} \affiliation{Kurum} \email{…}
    let group: Author[] = [];
    let lastWasAff = false;
    for (const c of sorted) {
      if (c.name === 'author') {
        if (lastWasAff) group = [];
        lastWasAff = false;
        const { rest, emails } = splitThanks(c.arg);
        const a: Author = { name: oneLine(rest), affiliations: [], email: emails[0], corresponding: emails.length > 0 };
        authors.push(a);
        group.push(a);
      } else if (c.name === 'affiliation') {
        const i = affIndex(c.arg);
        for (const a of group) if (!a.affiliations.includes(i)) a.affiliations.push(i);
        lastWasAff = true;
      } else if (c.name === 'alsoaffiliation') {
        const a = authors[authors.length - 1];
        if (a) a.affiliations.push(affIndex(c.arg));
      } else if (c.name === 'email') {
        const a = authors[authors.length - 1];
        if (a) {
          a.email = oneLine(c.arg);
          a.corresponding = true;
        }
      }
    }
  } else {
    // Standart article: \author{Ad\thanks{Kurum} \and Ad2 \\ Kurum2}
    for (const c of sorted.filter((c) => c.name === 'author')) {
      const parts = splitTop(c.arg, /\\and\b/);
      for (const part of parts) {
        const { rest, emails, notes: thanks } = splitThanks(part);
        const lines = rest.split(/\\\\(?:\[[^\]]*\])?/).map((l) => oneLine(l)).filter(Boolean);
        const name = lines.shift() ?? '';
        const affs = [...thanks, ...lines.map((l) => l.replace(/\\(textit|emph|small|footnotesize)\b\s*/g, '').replace(/[{}]/g, ''))]
          .filter((t) => t && !EMAIL_RE.test(t))
          .map(affIndex);
        const lineEmail = lines.map((l) => EMAIL_RE.exec(l)?.[0]).find(Boolean);
        const email = emails[0] ?? lineEmail;
        if (name) authors.push({ name, affiliations: affs, email, corresponding: !!email });
      }
    }
    if (authors.length) notes.push('Yazarlar standart \\author{…\\thanks{…}} yapısından tahmin edildi; kurum eşleşmelerini kontrol et.');
  }

  for (const a of authors) {
    if (!a.affiliations.length) notes.push(`"${a.name}" için kurum bilgisi bulunamadı.`);
  }
  return { authors, affiliations };
}

/** Üst düzeydeki (süslü parantez dışındaki) ayırıcıya göre böler. */
function splitTop(s: string, sep: RegExp): string[] {
  const out: string[] = [];
  let depth = 0;
  let last = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\' && depth === 0) {
      const mm = new RegExp(`^(?:${sep.source})`).exec(s.slice(i));
      if (mm) {
        out.push(s.slice(last, i));
        i += mm[0].length - 1;
        last = i + 1;
        continue;
      }
      i++;
      continue;
    }
    if (c === '\\') {
      i++;
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}') depth--;
  }
  out.push(s.slice(last));
  return out.map((x) => x.trim()).filter(Boolean);
}
