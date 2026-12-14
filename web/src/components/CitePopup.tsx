import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api, type RefDetails } from '../api';
import type { CiteEntry } from '../lib/bibDisplay';
import { Icon } from './Icon';

export interface CiteLinkInfo {
  key: string;
  /** The text the link covers in the PDF, e.g. "14" */
  label: string;
}

interface Props {
  links: CiteLinkInfo[];
  index: number;
  onIndex: (i: number) => void;
  /** Position in the scroller's content; above: the popup's bottom edge is at top */
  pos: { left: number; top: number; above: boolean; width: number };
  lookup: (key: string) => CiteEntry | null;
  onClose: () => void;
  onPointerInside: (inside: boolean) => void;
  onShowInReferences: (key: string) => void;
  onShowInBib?: (entry: CiteEntry) => void;
}

const details = new Map<string, Promise<RefDetails>>();

function fetchDetails(e: CiteEntry): Promise<RefDetails> {
  const id = e.doi ? `doi:${e.doi.toLowerCase()}` : `title:${e.title.toLowerCase()}`;
  let p = details.get(id);
  if (!p) {
    p = api.reference(e.doi ? { doi: e.doi } : { title: e.title });
    // A failure (offline) is tried again the next time
    p.catch(() => details.delete(id));
    details.set(id, p);
  }
  return p;
}

const host = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return 'PDF';
  }
};

export function CitePopup({ links, index, onIndex, pos, lookup, onClose, onPointerInside, onShowInReferences, onShowInBib }: Props) {
  const link = links[index];
  const entry = link ? lookup(link.key) : null;
  const [info, setInfo] = useState<RefDetails | null>(null);
  const [loading, setLoading] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [clamped, setClamped] = useState(false);
  const abstractRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setInfo(null);
    setExpanded(false);
    if (!entry) return;
    let live = true;
    setLoading(true);
    fetchDetails(entry)
      .then((d) => live && setInfo(d))
      .catch(() => live && setInfo(null))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
    // the entry is rebuilt on each render; its key and title identify it
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entry?.key, entry?.doi, entry?.title]);

  const abstract = entry?.abstract ?? info?.abstract ?? null;

  useLayoutEffect(() => {
    const el = abstractRef.current;
    setClamped(!!el && !expanded && el.scrollHeight > el.clientHeight + 2);
  }, [abstract, expanded]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowLeft' && index > 0) onIndex(index - 1);
      else if (e.key === 'ArrowRight' && index < links.length - 1) onIndex(index + 1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [index, links.length, onClose, onIndex]);

  if (!link) return null;
  const doi = entry?.doi ?? info?.doi ?? null;
  const titleUrl = doi ? `https://doi.org/${doi}` : (entry?.url ?? info?.landingUrl ?? null);
  const numeric = links.every((l) => /^[\d\s–-]+$/.test(l.label));
  const scholar = entry ? `https://scholar.google.com/scholar?q=${encodeURIComponent(entry.title)}` : null;

  return (
    <div
      className={`cite-popup${pos.above ? ' above' : ''}`}
      style={{ left: pos.left, top: pos.top, width: pos.width }}
      onMouseEnter={() => onPointerInside(true)}
      onMouseLeave={() => onPointerInside(false)}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <div className="cite-head">
        <span className="cite-labels">
          {numeric && '['}
          {links.map((l, i) => (
            <span key={i}>
              {i > 0 && (numeric ? ', ' : '; ')}
              <button className={i === index ? 'current' : ''} onClick={() => onIndex(i)}>
                {l.label || l.key}
              </button>
            </span>
          ))}
          {numeric && ']'}
        </span>
        <span className="spacer" />
        {links.length > 1 && (
          <>
            <span className="muted">
              {index + 1} / {links.length}
            </span>
            <button className="cite-icon" disabled={index === 0} onClick={() => onIndex(index - 1)} title="Previous reference">
              <Icon name="chevronRight" size={14} className="flip" />
            </button>
            <button className="cite-icon" disabled={index === links.length - 1} onClick={() => onIndex(index + 1)} title="Next reference">
              <Icon name="chevronRight" size={14} />
            </button>
          </>
        )}
        <button className="cite-icon" onClick={onClose} title="Close (Esc)">
          <Icon name="plus" size={15} className="rotate45" />
        </button>
      </div>

      {!entry ? (
        <div className="cite-body">
          <div className="cite-missing">
            <code>{link.key}</code> isn't in the project's .bib files.
          </div>
        </div>
      ) : (
        <div className="cite-body">
          {titleUrl ? (
            <a className="cite-title" href={titleUrl} target="_blank" rel="noreferrer">
              {entry.title}
            </a>
          ) : (
            <div className="cite-title">{entry.title}</div>
          )}
          <div className="cite-meta">
            {[entry.authors, [entry.venue, entry.year].filter(Boolean).join(', ')].filter(Boolean).join(' – ')}
          </div>
          {abstract ? (
            <>
              <div ref={abstractRef} className={`cite-abstract${expanded ? ' expanded' : ''}`}>
                {abstract}
              </div>
              {(clamped || expanded) && (
                <button className="cite-more" onClick={() => setExpanded((x) => !x)}>
                  {expanded ? 'Show less' : 'Show more'}
                </button>
              )}
            </>
          ) : (
            <div className="cite-abstract muted">{loading ? 'Looking up the abstract…' : 'No abstract available.'}</div>
          )}
          <div className="cite-links">
            {info?.citedBy != null &&
              (info.citedByUrl ? (
                <a href={info.citedByUrl} target="_blank" rel="noreferrer">
                  Cited by {info.citedBy}
                </a>
              ) : (
                <span className="muted">Cited by {info.citedBy}</span>
              ))}
            {scholar && (
              <a href={scholar} target="_blank" rel="noreferrer">
                Google Scholar
              </a>
            )}
            {doi && (
              <a href={`https://doi.org/${doi}`} target="_blank" rel="noreferrer">
                DOI
              </a>
            )}
            {onShowInBib && (
              <button onClick={() => onShowInBib(entry)} title={`Open ${entry.file} at this entry`}>
                Show in {entry.file.split('/').pop()}
              </button>
            )}
          </div>
        </div>
      )}

      <div className="cite-actions">
        {info?.pdfUrl && (
          <a className="cite-btn primary" href={info.pdfUrl} target="_blank" rel="noreferrer">
            <Icon name="external" size={13} /> [PDF] {host(info.pdfUrl)}
          </a>
        )}
        <button className="cite-btn" onClick={() => onShowInReferences(link.key)}>
          See in References
        </button>
      </div>
    </div>
  );
}
