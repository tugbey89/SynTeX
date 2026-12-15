import { DEFAULT_SKELETON, type JournalProfile } from './journals.ts';
import type { Draft } from './parse.ts';

/** The .bib file a skeleton cites when the project has none next to the main file. */
export const SKELETON_BIB = 'references';

/** What goes in a new, empty .bib file made for a skeleton (BibTeX ignores text outside entries). */
export const SKELETON_BIB_TEXT = '% BibTeX entries for the references; cite them in the text with \\cite{key}.\n';

/** Whether a main file has nothing to convert: empty or only whitespace. */
export function isBlank(text: string): boolean {
  return !text.trim();
}

/**
 * The draft of a new manuscript, for a main file that is still empty: placeholder title, authors,
 * abstract and keywords, and the journal's section headings without text. Rendered like any
 * draft, it gives the journal's preamble, front matter, statement sections and reference list.
 */
export function skeletonDraft(j: JournalProfile, bibFiles: string[] = [SKELETON_BIB]): Draft {
  const headings = j.skeleton ?? DEFAULT_SKELETON;
  return {
    sourceClass: 'article',
    title: 'Title',
    authors: [
      { name: 'First Author', affiliations: [0], email: 'first.author@example.com', corresponding: true },
      { name: 'Second Author', affiliations: [0], corresponding: false },
    ],
    affiliations: ['Department, Institution, City, Country'],
    abstract: '% [SynTeX] Abstract',
    keywords: ['keyword 1', 'keyword 2', 'keyword 3'],
    packages: [{ name: 'amsmath' }, { name: 'graphicx' }],
    extraPreamble: '',
    body: headings.join('\n\n'),
    backMatter: '',
    acknowledgments: '% [SynTeX] Acknowledgments',
    supportingInfo: '',
    tocEntry: '',
    bibFiles,
    notes: [
      `The main file was empty, so a ${j.name} skeleton was made: the journal's preamble, front matter with placeholders (title, authors, abstract, keywords) and its section headings, without text.`,
    ],
  };
}
