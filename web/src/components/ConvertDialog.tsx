import { Fragment, useEffect, useState } from 'react';
import { api, type AiReview, type CheckLevel, type ConvertOptions, type ConvertPreview, type Journal } from '../api';
import { Dialog, useAsyncAction } from './Dialog';

interface Props {
  project: string;
  main: string;
  images: string[];
  /** Saves unsaved changes before the dialog opens. */
  beforeAnalyse: () => Promise<void>;
  onOpenProject: (name: string) => void;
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

export function ConvertDialog({ project, main, images, beforeAnalyse, onOpenProject, onOpenAiSettings, onClose }: Props) {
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
  const [done, setDone] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const analyse = useAsyncAction();
  const convert = useAsyncAction();
  const review = useAsyncAction();
  const [aiReview, setAiReview] = useState<{ journal: string; result: AiReview } | null>(null);
  const runReview = () =>
    review.run(async () => setAiReview({ journal, result: await api.aiReview(project, main, journal) }));

  useEffect(() => {
    api.journals().then(setJournals);
    beforeAnalyse().then(() => setSaved(true));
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
    analyse.run(async () => setPreview(await api.convertPreview(project, main, journal, effectiveOptions)));
    localStorage.setItem('syntex.journal', journal);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saved, journal, optKey, project, main]);

  const errors = preview?.checks.filter((c) => c.level === 'error').length ?? 0;
  const run = () =>
    convert.run(async () => {
      const r = await api.convert(project, main, journal, effectiveOptions, overwrite);
      setDone(r.project);
    });

  return (
    <Dialog
      title="Convert to journal format"
      onClose={onClose}
      wide
      footer={
        done ? (
          <>
            <span className="footer-note ok-text">✓ Created project "{done}".</span>
            <button onClick={onClose}>Close</button>
            <button className="primary" onClick={() => onOpenProject(done)}>
              Open project
            </button>
          </>
        ) : (
          <>
            {preview && (
              <span className={`footer-note ${preview.outputExists && !overwrite ? 'warn-text' : ''}`}>
                {preview.outputExists && !overwrite ? (
                  <>
                    <code>{preview.outputPath}</code> already exists: tick “Replace it” above to convert.
                  </>
                ) : (
                  <>
                    Output: <code>{preview.outputPath}</code>
                  </>
                )}
              </span>
            )}
            <button onClick={onClose}>Cancel</button>
            <button
              className="primary"
              onClick={run}
              disabled={!preview || analyse.busy || convert.busy || (preview.outputExists && !overwrite)}
              title={preview?.outputExists && !overwrite ? `Project "${preview.outputProject}" already exists; tick “Replace it” first` : undefined}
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
              running heads). Written to a separate "-look" project; not for submission.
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
                  {review.busy ? 'AI is reading the paper…' : aiReview?.journal === journal ? '✨ Review again' : '✨ Review with AI'}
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

              {preview.outputExists && !done && (
                <label className="check warn-box">
                  <input type="checkbox" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} />
                  <span>
                    <code>{preview.outputPath}</code> already exists. Replace it (the old one is moved to the trash in
                    SynTeX's projects folder).
                  </span>
                </label>
              )}
              <p className="hint">
                Your source project isn't changed; the converted version is written to a separate folder next to it.
              </p>
            </div>
          )}
        </div>
      </div>
    </Dialog>
  );
}
