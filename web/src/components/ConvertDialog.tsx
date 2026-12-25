import { Fragment, useEffect, useRef, useState } from 'react';
import { api, type AiReview, type CheckLevel, type ConvertOptions, type ConvertPreview, type ConvertTarget, type Journal } from '../api';
import { Dialog, useAsyncAction } from './Dialog';
import { Icon } from './Icon';

interface Props {
  project: string;
  main: string;
  images: string[];
  /** Every file of the project, to warn before a new .tex file replaces one */
  files: string[];
  /** Saves unsaved changes before the dialog opens. */
  beforeAnalyse: () => Promise<void>;
  onOpenProject: (name: string) => void;
  /** Opens a new file the conversion wrote; asMain also makes it the main file. */
  onOpenFile: (path: string, asMain: boolean) => void;
  /** The main file was rewritten on disk: reload it and compile. */
  onReplaced: () => void;
  onOpenAiSettings: () => void;
  onClose: () => void;
}

const SEVERITY: Record<AiReview['items'][number]['severity'], string> = {
  major: 'Major',
  minor: 'Minor',
  suggestion: 'Suggestion',
};

const ICON: Record<CheckLevel, string> = { error: '✖', warning: '⚠', info: 'ℹ', ok: '✓' };

const PUBLISHER_NAMES: Record<string, string> = {
  APS: 'American Physical Society',
  AIP: 'AIP Publishing',
  ACS: 'American Chemical Society',
  RSC: 'Royal Society of Chemistry',
  Elsevier: 'Elsevier',
  article: 'General',
};

type DraftLayout = Required<Pick<ConvertOptions, 'columns' | 'citeStyle' | 'refOrder' | 'fontSize' | 'lineSpacing' | 'lineNumbers' | 'paper'>>;

const DEFAULT_LAYOUT: DraftLayout = {
  columns: 'one',
  citeStyle: 'numbers',
  refOrder: 'citation',
  fontSize: 11,
  lineSpacing: 'single',
  lineNumbers: false,
  paper: 'a4',
};

type TargetKind = ConvertTarget['kind'];

function savedTarget(): TargetKind {
  const t = localStorage.getItem('syntex.convertTarget');
  return t === 'replace' || t === 'folder' ? t : 'file';
}

/** "paper-prb" → "paper-prb.tex", as the server names it */
const withTex = (f: string) => {
  const t = f.trim().replace(/\\/g, '/').replace(/^\/+/, '');
  return !t || /\.tex$/i.test(t) ? t : `${t}.tex`;
};

function savedLayout(): DraftLayout {
  try {
    return { ...DEFAULT_LAYOUT, ...JSON.parse(localStorage.getItem('syntex.draftLayout') ?? '{}') };
  } catch {
    return DEFAULT_LAYOUT;
  }
}

/** A labelled select for one layout option */
function LayoutSelect<K extends keyof DraftLayout>(props: {
  label: string;
  name: K;
  layout: DraftLayout;
  choices: [DraftLayout[K], string][];
  disabled?: boolean;
  title?: string;
  onChange: (name: K, value: DraftLayout[K]) => void;
}) {
  const { label, name, layout, choices, disabled, title, onChange } = props;
  return (
    <label className="field layout-field" title={title}>
      <span>{label}</span>
      <select
        value={String(layout[name])}
        disabled={disabled}
        onChange={(e) => onChange(name, choices.find(([v]) => String(v) === e.target.value)![0])}
      >
        {choices.map(([v, text]) => (
          <option key={String(v)} value={String(v)}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
}

export function ConvertDialog({ project, main, images, files, beforeAnalyse, onOpenProject, onOpenFile, onReplaced, onOpenAiSettings, onClose }: Props) {
  const [journals, setJournals] = useState<Journal[]>([]);
  const [journal, setJournal] = useState(() => localStorage.getItem('syntex.journal') ?? 'prb');
  const [options, setOptions] = useState<ConvertOptions>(() => ({
    removeHeadings: true,
    timesFont: localStorage.getItem('syntex.timesFont') === '1',
    journalLook: localStorage.getItem('syntex.journalLook') === '1',
  }));
  const [layout, setLayout] = useState<DraftLayout>(savedLayout);
  const setLayoutOption = <K extends keyof DraftLayout>(name: K, value: DraftLayout[K]) =>
    setLayout((l) => {
      const next = { ...l, [name]: value };
      localStorage.setItem('syntex.draftLayout', JSON.stringify(next));
      return next;
    });
  const [preview, setPreview] = useState<ConvertPreview | null>(null);
  const [overwrite, setOverwrite] = useState(false);
  const [targetKind, setTargetKindState] = useState<TargetKind>(savedTarget);
  const setTargetKind = (t: TargetKind) => {
    localStorage.setItem('syntex.convertTarget', t);
    setTargetKindState(t);
    setOverwrite(false);
  };
  /** The new file's name; follows the suggestion until the user types one */
  const [fileName, setFileName] = useState('');
  const [fileEdited, setFileEdited] = useState(false);
  const [done, setDone] = useState<{ kind: TargetKind; name: string } | null>(null);
  const [saved, setSaved] = useState(false);
  const analyse = useAsyncAction();
  const convert = useAsyncAction();
  const review = useAsyncAction();
  const [aiReview, setAiReview] = useState<{ journal: string; result: AiReview } | null>(null);
  const runReview = () =>
    review.run(async () => setAiReview({ journal, result: await api.aiReview(project, main, journal) }));

  /** The newest preview asked for: an answer for an earlier choice of journal isn't shown */
  const asked = useRef(0);
  useEffect(() => {
    let live = true;
    void analyse.run(async () => {
      const list = api.journals().then((j) => live && setJournals(j));
      await beforeAnalyse();
      await list;
      if (live) setSaved(true);
    });
    return () => {
      live = false;
    };
    // only on open
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const current = journals.find((j) => j.id === journal);
  const effectiveOptions: ConvertOptions = {
    tocImage: current?.options.includes('tocImage') ? options.tocImage : undefined,
    removeHeadings: current?.options.includes('removeHeadings') ? options.removeHeadings : undefined,
    timesFont: options.timesFont || undefined,
    journalLook: (current?.options.includes('journalLook') && options.journalLook) || undefined,
    ...(current?.options.includes('columns') ? layout : {}),
  };
  const optKey = JSON.stringify(effectiveOptions);

  useEffect(() => {
    if (!saved) return;
    setDone(null);
    setOverwrite(false);
    review.setError(null);
    const n = ++asked.current;
    analyse.run(async () => {
      try {
        const p = await api.convertPreview(project, main, journal, effectiveOptions);
        if (n === asked.current) setPreview(p);
      } catch (e) {
        if (n === asked.current) throw e;
      }
    });
    localStorage.setItem('syntex.journal', journal);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saved, journal, optKey, project, main]);

  useEffect(() => {
    if (preview && !fileEdited) setFileName(preview.outputFile);
  }, [preview, fileEdited]);

  const file = withTex(fileName);
  const target: ConvertTarget = targetKind === 'file' ? { kind: 'file', file } : { kind: targetKind };
  const isMain = targetKind === 'file' && file === main;
  const exists = targetKind === 'file' ? files.includes(file) && !isMain : targetKind === 'folder' ? !!preview?.outputExists : false;
  const outputShown = targetKind === 'file' ? file : targetKind === 'replace' ? main : preview?.outputPath ?? '';
  const blocked = (exists && !overwrite) || (targetKind === 'file' && (!file || isMain));

  const errors = preview?.checks.filter((c) => c.level === 'error').length ?? 0;
  const run = () =>
    convert.run(async () => {
      const r = await api.convert(project, main, journal, effectiveOptions, overwrite, target);
      if (targetKind === 'replace') onReplaced();
      setDone({ kind: targetKind, name: r.file ?? r.project ?? '' });
    });

  const doneFooter = (d: { kind: TargetKind; name: string }) =>
    d.kind === 'folder' ? (
      <>
        <span className="footer-note ok-text">✓ Created project "{d.name}".</span>
        <button onClick={onClose}>Close</button>
        <button className="primary" onClick={() => onOpenProject(d.name)}>
          Open project
        </button>
      </>
    ) : d.kind === 'replace' ? (
      <>
        <span className="footer-note ok-text">
          ✓ {d.name} now uses the {current?.name} format; the old text is in its History.
        </span>
        <button className="primary" onClick={onClose}>
          Close
        </button>
      </>
    ) : (
      <>
        <span className="footer-note ok-text">✓ Wrote {d.name}.</span>
        <button onClick={onClose}>Close</button>
        <button onClick={() => onOpenFile(d.name, false)}>Open it</button>
        <button className="primary" onClick={() => onOpenFile(d.name, true)} title="Open it and compile it instead of the current main file">
          Make it the main file
        </button>
      </>
    );

  return (
    <Dialog
      title="Convert to journal format"
      onClose={onClose}
      wide
      footer={
        done ? (
          doneFooter(done)
        ) : (
          <>
            {preview && (
              <span className={`footer-note ${blocked ? 'warn-text' : ''}`}>
                {isMain ? (
                  <>
                    <code>{main}</code> is the main file: choose “Overwrite” to replace it.
                  </>
                ) : exists && !overwrite ? (
                  <>
                    <code>{outputShown}</code> already exists: tick “Replace it” to convert.
                  </>
                ) : outputShown ? (
                  <>
                    {targetKind === 'replace' ? 'Overwrites' : 'Output'}: <code>{outputShown}</code>
                  </>
                ) : (
                  'Give a name for the new file.'
                )}
              </span>
            )}
            <button onClick={onClose}>Cancel</button>
            <button
              className="primary"
              onClick={run}
              disabled={!preview || analyse.busy || convert.busy || blocked}
            >
              {convert.busy ? 'Converting…' : errors ? `Convert anyway (${errors} ${errors === 1 ? 'error' : 'errors'})` : 'Convert'}
            </button>
          </>
        )
      }
    >
      <div className="convert">
        <div className="journal-list">
          {journals.map((j, i) => (
            <Fragment key={j.id}>
              {j.publisher !== journals[i - 1]?.publisher && (
                <div className="journal-group">{PUBLISHER_NAMES[j.publisher] ?? j.publisher}</div>
              )}
              <button className={`journal ${j.id === journal ? 'active' : ''}`} onClick={() => setJournal(j.id)}>
                <b>{j.name}</b>
                <span>{j.articleType}</span>
              </button>
            </Fragment>
          ))}
        </div>

        <div className="convert-main">
          <fieldset className="convert-target">
            <legend>Write the converted paper to</legend>
            <label className="check">
              <input type="radio" name="convert-target" checked={targetKind === 'file'} onChange={() => setTargetKind('file')} />
              <span>
                A new .tex file in this project:{' '}
                <input
                  className="target-name"
                  value={fileName}
                  placeholder="paper-prb.tex"
                  spellCheck={false}
                  onFocus={() => setTargetKind('file')}
                  onChange={(e) => {
                    setFileEdited(true);
                    setOverwrite(false);
                    setFileName(e.target.value);
                  }}
                />
              </span>
            </label>
            <label className="check">
              <input type="radio" name="convert-target" checked={targetKind === 'replace'} onChange={() => setTargetKind('replace')} />
              <span>
                Overwrite <code>{main}</code> (its current text stays in the file's History)
              </span>
            </label>
            <label className="check">
              <input type="radio" name="convert-target" checked={targetKind === 'folder'} onChange={() => setTargetKind('folder')} />
              <span>
                A copy of the whole project in a new folder next to it
                {preview && targetKind === 'folder' && (
                  <>
                    : <code>{preview.outputPath}</code>
                  </>
                )}
              </span>
            </label>
            {exists && !done && (
              <label className="check warn-box">
                <input type="checkbox" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} />
                <span>
                  <code>{outputShown}</code> already exists. Replace it (
                  {targetKind === 'folder'
                    ? "the old one is moved to the trash in SynTeX's projects folder"
                    : "its current text stays in the file's History"}
                  ).
                </span>
              </label>
            )}
          </fieldset>

          {current?.options.includes('tocImage') && (
            <label className="field inline">
              <span>{current.publisher === 'Elsevier' ? 'Graphical abstract' : 'TOC graphic'}</span>
              <select
                value={options.tocImage ?? ''}
                onChange={(e) => setOptions((o) => ({ ...o, tocImage: e.target.value || undefined }))}
              >
                <option value="">None (placeholder)</option>
                {images.map((i) => (
                  <option key={i}>{i}</option>
                ))}
              </select>
            </label>
          )}
          {current?.options.includes('removeHeadings') && (
            <label className="check">
              <input
                type="checkbox"
                checked={!!options.removeHeadings}
                onChange={(e) => setOptions((o) => ({ ...o, removeHeadings: e.target.checked }))}
              />
              Remove section headings ({current.name} doesn't use subheadings; headings are kept as comments)
            </label>
          )}

          {current?.options.includes('columns') && (
            <fieldset className="draft-layout">
              <legend>Layout</legend>
              <LayoutSelect
                label="Columns"
                name="columns"
                layout={layout}
                onChange={setLayoutOption}
                choices={[
                  ['one', 'One column'],
                  ['two', 'Two columns'],
                ]}
              />
              <LayoutSelect
                label="Citations"
                name="citeStyle"
                layout={layout}
                onChange={setLayoutOption}
                choices={[
                  ['numbers', 'Numbers in brackets [3]'],
                  ['super', 'Superscript numbers ³'],
                  ['authoryear', 'Author–year (Smith, 2020)'],
                ]}
              />
              <LayoutSelect
                label="Reference list"
                name="refOrder"
                layout={layout}
                onChange={setLayoutOption}
                disabled={layout.citeStyle === 'authoryear'}
                title={layout.citeStyle === 'authoryear' ? 'Author–year references are always listed alphabetically' : undefined}
                choices={[
                  ['citation', 'In order of citation'],
                  ['alphabetical', 'Alphabetical'],
                ]}
              />
              <LayoutSelect
                label="Font size"
                name="fontSize"
                layout={layout}
                onChange={setLayoutOption}
                choices={[
                  [10, '10 pt'],
                  [11, '11 pt'],
                  [12, '12 pt'],
                ]}
              />
              <LayoutSelect
                label="Line spacing"
                name="lineSpacing"
                layout={layout}
                onChange={setLayoutOption}
                choices={[
                  ['single', 'Single'],
                  ['onehalf', '1.5'],
                  ['double', 'Double (for review)'],
                ]}
              />
              <LayoutSelect
                label="Paper"
                name="paper"
                layout={layout}
                onChange={setLayoutOption}
                choices={[
                  ['a4', 'A4'],
                  ['letter', 'US Letter'],
                ]}
              />
              <label className="check layout-check">
                <input
                  type="checkbox"
                  checked={layout.lineNumbers}
                  onChange={(e) => setLayoutOption('lineNumbers', e.target.checked)}
                />
                Line numbers in the margin (for review)
              </label>
            </fieldset>
          )}

          {current?.options.includes('journalLook') && (
            <label className="check">
              <input
                type="checkbox"
                checked={!!options.journalLook}
                onChange={(e) => {
                  localStorage.setItem('syntex.journalLook', e.target.checked ? '1' : '0');
                  setOptions((o) => ({ ...o, journalLook: e.target.checked }));
                }}
              />
              Journal look: preview styled after the published {current.name} page (two columns, fonts, masthead colours,
              running heads). Named with "-look" so it doesn't replace the submission version; not for submission.
            </label>
          )}

          <label className="check">
            <input
              type="checkbox"
              disabled={!!effectiveOptions.journalLook}
              checked={!!options.timesFont || !!effectiveOptions.journalLook}
              onChange={(e) => {
                localStorage.setItem('syntex.timesFont', e.target.checked ? '1' : '0');
                setOptions((o) => ({ ...o, timesFont: e.target.checked }));
              }}
            />
            Times-like font (TeX Gyre Termes text, newtx math) instead of LaTeX's default Latin Modern
          </label>

          {analyse.busy && !preview && <p className="muted">Analyzing the draft…</p>}
          {analyse.error && <p className="form-error">{analyse.error}</p>}
          {convert.error && <p className="form-error">{convert.error}</p>}

          {preview && (
            <div className={analyse.busy ? 'stale' : ''}>
              <section className="summary">
                <div className="summary-title">{preview.draft.title || <i>No title</i>}</div>
                <ul className="authors">
                  {preview.draft.authors.map((a, i) => (
                    <li key={i}>
                      <b>{a.name}</b>
                      {a.corresponding && <span title={a.email}> ✉</span>}
                      <span className="muted"> — {a.affiliations.join('; ') || 'no affiliation'}</span>
                    </li>
                  ))}
                </ul>
                <div className="stats">
                  <span>Abstract: {preview.draft.abstractWords} words</span>
                  <span>Text: ≈{preview.draft.bodyWords} words</span>
                  <span>{preview.draft.figures} figures</span>
                  <span>{preview.draft.tables} tables</span>
                  <span>{preview.draft.keywords.length} keywords</span>
                  <span className="muted">source class: {preview.draft.sourceClass}</span>
                </div>
              </section>

              <h4>Journal requirements</h4>
              <ul className="checks">
                {preview.checks.map((c, i) => (
                  <li key={i} className={c.level}>
                    <span className="ico">{ICON[c.level]}</span>
                    {c.message}
                  </li>
                ))}
              </ul>

              <h4>
                AI content review{' '}
                <button className="ai-review-btn" onClick={runReview} disabled={review.busy}>
                  {review.busy ? (
                    'AI is reading the paper…'
                  ) : (
                    <>
                      <Icon name="ai" size={13} /> {aiReview?.journal === journal ? 'Review again' : 'Review'}
                    </>
                  )}
                </button>
              </h4>
              {!aiReview && !review.busy && !review.error && (
                <p className="hint">
                  Have AI check whether the abstract, introduction and claims meet {current?.name}'s expectations. This sends
                  the whole paper to the provider of the review model chosen in the AI settings and can take a minute or two.
                </p>
              )}
              {review.error && (
                <p className="form-error">
                  {review.error}{' '}
                  {/not connected|Invalid API key|doesn't know this model/.test(review.error) && (
                    <button className="link" onClick={onOpenAiSettings}>
                      Open AI settings
                    </button>
                  )}
                </p>
              )}
              {aiReview && aiReview.journal === journal && (
                <div className="ai-review">
                  <p>{aiReview.result.summary}</p>
                  <ul>
                    {aiReview.result.items.map((it, i) => (
                      <li key={i} className={it.severity}>
                        <div>
                          <span className="sev">{SEVERITY[it.severity]}</span> <b>{it.area}</b> — {it.message}
                        </div>
                        {it.quote && <blockquote>“{it.quote}”</blockquote>}
                        {it.suggestion && <div className="suggestion">→ {it.suggestion}</div>}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {aiReview && aiReview.journal !== journal && (
                <p className="hint">The last AI review was for another journal; review again for this one.</p>
              )}

              {preview.notes.length > 0 && (
                <>
                  <h4>What the conversion will do</h4>
                  <ul className="notes">
                    {preview.notes.map((n, i) => (
                      <li key={i}>{n}</li>
                    ))}
                  </ul>
                </>
              )}

              {preview.journal.sources.length > 0 && (
                <p className="hint">
                  Requirements are based on these official pages:{' '}
                  {preview.journal.sources.map((s, i) => (
                    <span key={s}>
                      {i > 0 && ', '}
                      <a href={s} target="_blank" rel="noreferrer">
                        {new URL(s).hostname}
                      </a>
                    </span>
                  ))}
                  . Journals may change their guidelines; check before you submit.
                </p>
              )}

            </div>
          )}
        </div>
      </div>
    </Dialog>
  );
}
