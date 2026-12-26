/** Looking for a better source for a citation: asks for papers, reads them and has each compared with the sentence. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { renameKey, type CitePlace, type CitedWork } from '../../../shared/citeCheck.ts';
import { api, type CitationResult, type SourceCandidate } from '../api';
import { findPdf } from './findPdf';

export interface ReadCandidate extends SourceCandidate {
  /** null: neither its PDF nor an abstract could be read */
  result: (CitationResult & { basis: 'pdf' | 'abstract' }) | null;
  /** Its PDF, found on the internet, to be kept if the paper is used */
  file: File | null;
  problem?: string;
}

export interface SourceSearch {
  busy: 'searching' | 'reading' | null;
  needs: string;
  total: number;
  read: ReadCandidate[];
  error: string | null;
}

const AT_ONCE = 3;
/** The candidate's stand-in for the key in the sentence */
const KEY = 'candidate';

export interface SearchInput {
  /** The sentence; without a citation of its own (a claim that needs one), the source goes at its end */
  place: Pick<CitePlace, 'sentence' | 'before' | 'after'>;
  key: string | null;
  now: { title: string; reason: string } | null;
  cited: string[];
  own: CitedWork[];
  /** The project's PDF of one of its own references */
  pdfOf: (key: string) => string | null;
}

export function useSourceSearch(project: string) {
  const [searches, setSearches] = useState<Map<string, SourceSearch>>(new Map());
  const running = useRef(new Map<string, AbortController>());
  useEffect(() => {
    const all = running.current;
    return () => all.forEach((c) => c.abort());
  }, []);

  const stop = useCallback((id: string) => running.current.get(id)?.abort(), []);
  const forget = useCallback((id: string) => {
    running.current.get(id)?.abort();
    setSearches((m) => new Map([...m].filter(([k]) => k !== id)));
  }, []);

  const search = useCallback(
    async (id: string, input: SearchInput) => {
      if (running.current.has(id)) return;
      const ctrl = new AbortController();
      running.current.set(id, ctrl);
      const set = (change: (s: SourceSearch) => SourceSearch) => setSearches((m) => new Map(m).set(id, change(m.get(id)!)));
      setSearches((m) => new Map(m).set(id, { busy: 'searching', needs: '', total: 0, read: [], error: null }));
      const { before, after } = input.place;
      const sentence = input.key === null ? `${input.place.sentence} ⟦${KEY}⟧` : renameKey(input.place.sentence, input.key, KEY);
      const place = { sentence, before, after };
      try {
        const { needs, candidates } = await api.suggestSources(project, { place, key: KEY, now: input.now, cited: input.cited, own: input.own }, ctrl.signal);
        set((s) => ({ ...s, busy: 'reading', needs, total: candidates.length }));
        const queue = candidates.map((c, i) => ({ c, i }));
        const done: (ReadCandidate & { i: number })[] = [];
        const one = async (c: SourceCandidate): Promise<ReadCandidate> => {
          const mine = input.own.find((o) => o.key === c.key);
          const work: CitedWork = { ...(mine ?? { eprint: null }), key: KEY, title: c.title, authors: c.authors, year: c.year, doi: c.doi, abstract: c.abstract || null };
          const pdf = c.key ? input.pdfOf(c.key) : null;
          const found = pdf ? null : await findPdf(work, ctrl.signal).catch(() => null);
          ctrl.signal.throwIfAborted();
          const result = await api.judgeSource(project, { work, place, pdf, pages: found?.pages ?? null }, ctrl.signal);
          return { ...c, result, file: found?.file ?? null };
        };
        const worker = async () => {
          for (let next = queue.shift(); next && !ctrl.signal.aborted; next = queue.shift()) {
            const { c, i } = next;
            const r = await one(c).catch((e): ReadCandidate => ({ ...c, result: null, file: null, problem: (e as Error).message }));
            if (ctrl.signal.aborted) return;
            done.push({ ...r, i });
            const rank = (x: ReadCandidate) => ['supports', 'partly', 'not-found', 'contradicts'].indexOf(x.result?.verdict ?? 'contradicts');
            const read = [...done].sort((a, b) => rank(a) - rank(b) || a.i - b.i);
            set((s) => ({ ...s, read }));
          }
        };
        await Promise.all(Array.from({ length: AT_ONCE }, worker));
        const problems = done.filter((d) => d.problem);
        if (done.length && problems.length === done.length) throw new Error(problems[0].problem);
      } catch (e) {
        if (!ctrl.signal.aborted) set((s) => ({ ...s, error: (e as Error).message }));
      } finally {
        running.current.delete(id);
        setSearches((m) => (m.has(id) ? new Map(m).set(id, { ...m.get(id)!, busy: null }) : m));
      }
    },
    [project],
  );
  return { searches, search, stop, forget };
}
