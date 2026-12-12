import { useEffect, useState } from 'react';
import { api, type AiReview, type CheckLevel, type ConvertOptions, type ConvertPreview, type Journal } from '../api';
import { Dialog, useAsyncAction } from './Dialog';

interface Props {
  project: string;
  main: string;
  images: string[];
  /** Pencere açılmadan önce kaydedilmemiş değişiklikleri kaydeder. */
  beforeAnalyse: () => Promise<void>;
  onOpenProject: (name: string) => void;
  onOpenAiSettings: () => void;
  onClose: () => void;
}

const SEVERITY: Record<AiReview['items'][number]['severity'], string> = {
  major: 'Önemli',
  minor: 'Küçük',
  suggestion: 'Öneri',
};

const ICON: Record<CheckLevel, string> = { error: '✖', warning: '⚠', info: 'ℹ', ok: '✓' };

export function ConvertDialog({ project, main, images, beforeAnalyse, onOpenProject, onOpenAiSettings, onClose }: Props) {
  const [journals, setJournals] = useState<Journal[]>([]);
  const [journal, setJournal] = useState(() => localStorage.getItem('syntex.journal') ?? 'prb');
  const [options, setOptions] = useState<ConvertOptions>({ removeHeadings: true });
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
    // yalnızca açılışta
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const current = journals.find((j) => j.id === journal);
  const effectiveOptions: ConvertOptions = {
    tocImage: current?.options.includes('tocImage') ? options.tocImage : undefined,
    removeHeadings: current?.options.includes('removeHeadings') ? options.removeHeadings : undefined,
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
      title="Dergi formatına dönüştür"
      onClose={onClose}
      wide
      footer={
        done ? (
          <>
            <span className="footer-note ok-text">✓ "{done}" projesi oluşturuldu.</span>
            <button onClick={onClose}>Kapat</button>
            <button className="primary" onClick={() => onOpenProject(done)}>
              Projeyi aç
            </button>
          </>
        ) : (
          <>
            {preview && (
              <span className="footer-note">
                Çıktı: <code>projects/{preview.outputProject}</code>
              </span>
            )}
            <button onClick={onClose}>Vazgeç</button>
            <button
              className="primary"
              onClick={run}
              disabled={!preview || analyse.busy || convert.busy || (preview.outputExists && !overwrite)}
            >
              {convert.busy ? 'Dönüştürülüyor…' : errors ? `Yine de dönüştür (${errors} hata)` : 'Dönüştür'}
            </button>
          </>
        )
      }
    >
      <div className="convert">
        <div className="journal-list">
          {journals.map((j) => (
            <button key={j.id} className={`journal ${j.id === journal ? 'active' : ''}`} onClick={() => setJournal(j.id)}>
              <b>{j.name}</b>
              <span>
                {j.publisher} · {j.articleType}
              </span>
            </button>
          ))}
        </div>

        <div className="convert-main">
          {current?.options.includes('tocImage') && (
            <label className="field inline">
              <span>TOC görseli</span>
              <select
                value={options.tocImage ?? ''}
                onChange={(e) => setOptions((o) => ({ ...o, tocImage: e.target.value || undefined }))}
              >
                <option value="">Seçilmedi (yer tutucu)</option>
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
              Bölüm başlıklarını kaldır (Nano Letters alt başlık kullanmıyor; başlıklar yorum satırı olarak kalır)
            </label>
          )}

          {analyse.busy && !preview && <p className="muted">Taslak inceleniyor…</p>}
          {analyse.error && <p className="form-error">{analyse.error}</p>}
          {convert.error && <p className="form-error">{convert.error}</p>}

          {preview && (
            <div className={analyse.busy ? 'stale' : ''}>
              <section className="summary">
                <div className="summary-title">{preview.draft.title || <i>Başlık yok</i>}</div>
                <ul className="authors">
                  {preview.draft.authors.map((a, i) => (
                    <li key={i}>
                      <b>{a.name}</b>
                      {a.corresponding && <span title={a.email}> ✉</span>}
                      <span className="muted"> — {a.affiliations.join('; ') || 'kurum yok'}</span>
                    </li>
                  ))}
                </ul>
                <div className="stats">
                  <span>Özet: {preview.draft.abstractWords} kelime</span>
                  <span>Metin: ≈{preview.draft.bodyWords} kelime</span>
                  <span>{preview.draft.figures} şekil</span>
                  <span>{preview.draft.tables} tablo</span>
                  <span>{preview.draft.keywords.length} anahtar kelime</span>
                  <span className="muted">kaynak sınıf: {preview.draft.sourceClass}</span>
                </div>
              </section>

              <h4>Dergi kuralları</h4>
              <ul className="checks">
                {preview.checks.map((c, i) => (
                  <li key={i} className={c.level}>
                    <span className="ico">{ICON[c.level]}</span>
                    {c.message}
                  </li>
                ))}
              </ul>

              <h4>
                AI içerik denetimi{' '}
                <button className="ai-review-btn" onClick={runReview} disabled={review.busy}>
                  {review.busy ? 'Claude makaleyi okuyor…' : aiReview?.journal === journal ? '✨ Yeniden denetle' : '✨ AI ile denetle'}
                </button>
              </h4>
              {!aiReview && !review.busy && !review.error && (
                <p className="hint">
                  Özetin, girişin ve iddiaların {current?.name} beklentilerine uygunluğunu Claude'a okut. Bu, makalenin tamamını
                  Anthropic'e gönderir ve bir-iki dakika sürebilir.
                </p>
              )}
              {review.error && (
                <p className="form-error">
                  {review.error}{' '}
                  {/bağlantısı yok|anahtarı geçersiz/.test(review.error) && (
                    <button className="link" onClick={onOpenAiSettings}>
                      AI ayarlarını aç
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
                <p className="hint">Son AI denetimi başka bir dergi için yapıldı; bu dergi için yeniden denetle.</p>
              )}

              {preview.notes.length > 0 && (
                <>
                  <h4>Dönüştürmede yapılacaklar</h4>
                  <ul className="notes">
                    {preview.notes.map((n, i) => (
                      <li key={i}>{n}</li>
                    ))}
                  </ul>
                </>
              )}

              {preview.journal.sources.length > 0 && (
                <p className="hint">
                  Kurallar şu resmî sayfalara göre:{' '}
                  {preview.journal.sources.map((s, i) => (
                    <span key={s}>
                      {i > 0 && ', '}
                      <a href={s} target="_blank" rel="noreferrer">
                        {new URL(s).hostname}
                      </a>
                    </span>
                  ))}
                  . Dergiler rehberlerini değiştirebilir; göndermeden önce kontrol et.
                </p>
              )}

              {preview.outputExists && !done && (
                <label className="check warn-box">
                  <input type="checkbox" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} />
                  "{preview.outputProject}" projesi zaten var. Yenisiyle değiştir (eskisi <code>projects/.trash</code>{' '}
                  klasörüne taşınır).
                </label>
              )}
              <p className="hint">Kaynak projen değişmez; dönüştürülmüş hali ayrı bir projeye yazılır.</p>
            </div>
          )}
        </div>
      </div>
    </Dialog>
  );
}
