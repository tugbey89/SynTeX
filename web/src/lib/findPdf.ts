import { isPdfOf, type CitedWork } from '../../../shared/citeCheck.ts';
import { api } from '../api';
import { readPdfText } from './sourceText';

/** What's offered as a work's PDF now and then is another paper: so many are tried */
const TRIES = 3;

/** "Slack_1973_Nonmetallic_Crystals_with_High.pdf" */
export function pdfName(work: { authors: string; year: string; title: string }): string {
  const surname = work.authors.split(',')[0].match(/\p{L}{2,}(?:-\p{L}+)*/gu)?.at(-1) ?? 'Paper';
  const words = work.title.match(/[\p{L}\p{N}-]+/gu)?.slice(0, 5) ?? [];
  return `${[surname, work.year, ...words].filter(Boolean).join('_')}.pdf`;
}

/** A free PDF of a work and its text, checked to be that work; null when there's none. */
export async function findPdf(work: CitedWork, signal?: AbortSignal): Promise<{ file: File; pages: string[] } | null> {
  const skip: string[] = [];
  for (let i = 0; i < TRIES; i++) {
    const got = await api.openPdf({ doi: work.doi, eprint: work.eprint, title: work.title }, skip, signal);
    if (!got) return null;
    const pages = await readPdfText(got.data, signal).catch(() => []);
    signal?.throwIfAborted();
    if (isPdfOf(work, pages.slice(0, 2))) return { file: new File([got.data], pdfName(work), { type: 'application/pdf' }), pages };
    if (!got.url) return null;
    skip.push(got.url);
  }
  return null;
}
