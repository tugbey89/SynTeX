import { useEffect, useMemo, useRef, useState } from 'react';
import { findMatches, queryRegExp, replaceMatches, type Match, type SearchQuery } from '../../../shared/projectSearch.ts';
import { Icon } from './Icon';

interface Props {
  /** The project's texts as they are in the editor */
  texts: () => Map<string, string>;
  /** Changes when a text did */
  version: unknown;
  /** Text to search for, given with Ctrl+Shift+F (the selection) */
  start: { text: string; nonce: number } | null;
  onOpen: (file: string, from: number, to: number) => void;
  /** Writes the new texts; `count` replacements were made */
  onReplace: (files: Map<string, string>, count: number) => Promise<void>;
}

const MAX_MATCHES = 2000;
/** The column is narrow: only this much is shown before the match, so the match itself is in view */
const lead = (s: string) => (s.length > 18 ? `…${s.slice(-16)}` : s);
/** Matches listed per file before "show all" */
const PER_FILE = 50;

/** Search and replace in all of the project's text files. */
export function SearchPanel({ texts, version, start, onOpen, onReplace }: Props) {
  const [query, setQuery] = useState<SearchQuery>({ text: start?.text ?? '' });
  const [typed, setTyped] = useState(query.text);
  const [replacement, setReplacement] = useState('');
  const [replacing, setReplacing] = useState(false);
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const [all, setAll] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [scanVersion, setScanVersion] = useState(version);
  const input = useRef<HTMLInputElement>(null);

  // Debounce document edit re-scans so typing doesn't synchronously scan every file on each keystroke.
  useEffect(() => {
    const id = window.setTimeout(() => setScanVersion(version), 250);
    return () => window.clearTimeout(id);
  }, [version]);

  useEffect(() => {
    if (start?.text) {
      setTyped(start.text);
      setQuery((q) => ({ ...q, text: start.text, regex: false }));
    }
    input.current?.focus();
    input.current?.select();
  }, [start]);

  // Search after a pause in typing
  useEffect(() => {
    const id = window.setTimeout(() => setQuery((q) => (q.text === typed ? q : { ...q, text: typed })), 180);
    return () => window.clearTimeout(id);
  }, [typed]);

  const { groups, total, more, error, re } = useMemo(() => {
    let re: RegExp | null;
    try {
      re = queryRegExp(query);
    } catch (e) {
      return { groups: [], total: 0, more: false, error: (e as Error).message.replace(/^Invalid regular expression: /, ''), re: null };
    }
    const groups: { file: string; matches: Match[] }[] = [];
    let total = 0;
    if (re) {
      for (const [file, text] of [...texts()].sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true }))) {
        const matches = findMatches(text, re, MAX_MATCHES + 1 - total);
        if (matches.length) groups.push({ file, matches });
        total += matches.length;
        if (total > MAX_MATCHES) break;
      }
    }
    return { groups, total: Math.min(total, MAX_MATCHES), more: total > MAX_MATCHES, error: null, re };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, scanVersion, texts]);

  const stale = typed !== query.text;
  const replace = async (files: string[], only?: number) => {
    if (!re || busy || stale) return;
    const next = new Map<string, string>();
    let count = 0;
    for (const file of files) {
      const old = texts().get(file);
      if (old === undefined) continue;
      const r = replaceMatches(old, re, replacement, !!query.regex, only);
      if (!r.count || r.text === old) continue;
      next.set(file, r.text);
      count += r.count;
    }
    if (!next.size) return;
    setBusy(true);
    try {
      await onReplace(next, count);
    } finally {
      setBusy(false);
    }
  };

  const toggle = (key: 'matchCase' | 'wholeWord' | 'regex', label: string, title: string) => (
    <button className={`search-opt${query[key] ? ' on' : ''}`} aria-pressed={!!query[key]} title={title} onClick={() => setQuery((q) => ({ ...q, [key]: !q[key] }))}>
      {label}
    </button>
  );
  const flip = (set: Set<string>, file: string) => {
    const n = new Set(set);
    if (!n.delete(file)) n.add(file);
    return n;
  };

  return (
    <div className="search-panel">
      <div className="search-form">
        <div className="search-row">
          <button className="icon-btn" title={replacing ? 'Hide replace' : 'Replace too'} aria-expanded={replacing} onClick={() => setReplacing((r) => !r)}>
            <Icon name="chevron" size={12} className={replacing ? 'open' : ''} />
          </button>
          <div className="search-input">
            <input ref={input} value={typed} placeholder="Search in all files" aria-label="Search in all files" spellCheck={false} onChange={(e) => setTyped(e.target.value)} />
            {toggle('matchCase', 'Aa', 'Match capital letters')}
            {toggle('wholeWord', 'ab', 'Whole words only')}
            {toggle('regex', '.*', 'Regular expression ($1 in the replacement is the first group)')}
          </div>
        </div>
        {replacing && (
          <div className="search-row">
            <span className="icon-btn" />
            <div className="search-input">
              <input value={replacement} placeholder="Replace with" aria-label="Replace with" spellCheck={false} onChange={(e) => setReplacement(e.target.value)} />
              <button className="search-all" disabled={!total || busy || more || stale} title={more ? 'Too many matches to replace at once' : 'Replace in every file'} onClick={() => void replace(groups.map((g) => g.file))}>
                Replace all
              </button>
            </div>
          </div>
        )}
      </div>
      <div className="search-summary muted">
        {error ? (
          <span className="form-error">{error}</span>
        ) : !query.text ? (
          'Searches every text file of the project, with what’s typed but not saved.'
        ) : total ? (
          `${more ? `More than ${total}` : total} ${total === 1 ? 'match' : 'matches'} in ${groups.length} ${groups.length === 1 ? 'file' : 'files'}`
        ) : (
          'No matches'
        )}
      </div>
      <ul className="search-results">
        {groups.map(({ file, matches }) => (
          <li key={file}>
            <div className="search-file" onClick={() => setClosed((s) => flip(s, file))}>
              <Icon name="chevron" size={11} className={closed.has(file) ? '' : 'open'} />
              <span className="search-file-name" title={file}>
                {file}
              </span>
              {replacing && (
                <button
                  className="link"
                  disabled={busy || stale}
                  onClick={(e) => {
                    e.stopPropagation();
                    void replace([file]);
                  }}
                >
                  Replace
                </button>
              )}
              <span className="count">{matches.length}</span>
            </div>
            {!closed.has(file) && (
              <ul>
                {matches.slice(0, all.has(file) ? undefined : PER_FILE).map((m) => (
                  <li key={m.from} className="search-match" onClick={() => onOpen(file, m.from, m.to)} title={`${m.before}${m.match}${m.after}`}>
                    <span className="search-line">{m.line}</span>
                    <span className="search-text">
                      {lead(m.before)}
                      <mark className={replacing && replacement ? 'gone' : ''}>{m.match}</mark>
                      {replacing && replacement && (
                        <ins>{query.regex ? replaceMatches(texts().get(file)?.slice(m.from, m.to) ?? m.match, re!, replacement, true).text : replacement}</ins>
                      )}
                      {m.after}
                    </span>
                    {replacing && (
                      <button
                        className="icon-btn"
                        title="Replace this one"
                        disabled={busy || stale}
                        onClick={(e) => {
                          e.stopPropagation();
                          void replace([file], m.from);
                        }}
                      >
                        <Icon name="check" size={13} />
                      </button>
                    )}
                  </li>
                ))}
                {matches.length > PER_FILE && !all.has(file) && (
                  <li>
                    <button className="link" onClick={() => setAll((s) => flip(s, file))}>
                      Show all {matches.length}
                    </button>
                  </li>
                )}
              </ul>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
