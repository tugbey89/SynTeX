import { useEffect, useRef, useState } from 'react';
import { diffWords } from '../../../shared/diff.ts';
import { api, type AiSource, type Diagnostic, type FixEdit, type RewriteAction } from '../api';
import { Dialog, useAsyncAction } from './Dialog';
import type { TextSelection } from './Editor';

/** Kelime düzeyinde fark: silinenler kırmızı üstü çizili, eklenenler yeşil. */
export function DiffView({ before, after }: { before: string; after: string }) {
  const ops = diffWords(before, after);
  return (
    <pre className="diff">
      {ops.map((o, i) =>
        o.op === 'eq' ? (
          <span key={i}>{o.text}</span>
        ) : (
          <span key={i} className={o.op}>
            {o.text}
          </span>
        ),
      )}
    </pre>
  );
}

const NO_CREDENTIALS = 'Claude API bağlantısı yok';

function AiError({ message, onOpenSettings }: { message: string; onOpenSettings: () => void }) {
  return (
    <div className="form-error">
      {message}
      {(message.startsWith(NO_CREDENTIALS) || message.startsWith('API anahtarı geçersiz')) && (
        <>
          {' '}
          <button className="link" onClick={onOpenSettings}>
            AI ayarlarını aç
          </button>
        </>
      )}
    </div>
  );
}

// --- Ayarlar ---------------------------------------------------------------

const SOURCE_TEXT: Record<Exclude<AiSource, null>, string> = {
  settings: 'SynTeX ayarlarına kaydedilmiş API anahtarı kullanılıyor.',
  env: 'ANTHROPIC_API_KEY ortam değişkeni kullanılıyor.',
  profile: '`ant auth login` ile oluşturulan oturum kullanılıyor.',
};

export function AiSettingsDialog({ onChanged, onClose }: { onChanged: (s: AiSource) => void; onClose: () => void }) {
  const [source, setSource] = useState<AiSource | undefined>(undefined);
  const [model, setModel] = useState('');
  const [key, setKey] = useState('');
  const { busy, error, run } = useAsyncAction();

  useEffect(() => {
    api.aiStatus().then((s) => {
      setSource(s.source);
      setModel(s.model);
    });
  }, []);

  const save = (k: string | null) =>
    run(async () => {
      const r = await api.aiSetKey(k);
      setSource(r.source);
      setKey('');
      onChanged(r.source);
    });

  return (
    <Dialog
      title="AI ayarları (Claude API)"
      onClose={onClose}
      footer={
        <>
          {source === 'settings' && (
            <button className="danger-text" disabled={busy} onClick={() => save(null)}>
              Kayıtlı anahtarı sil
            </button>
          )}
          <span className="spacer" />
          <button onClick={onClose}>Kapat</button>
          <button className="primary" disabled={busy || !key.trim()} onClick={() => save(key)}>
            Kaydet
          </button>
        </>
      }
    >
      <p className={source ? 'ok-text' : 'muted'}>
        {source === undefined ? 'Denetleniyor…' : source ? `✓ ${SOURCE_TEXT[source]}` : 'Henüz bir bağlantı yok.'}
        {model && <span className="muted"> Model: {model}</span>}
      </p>
      <p className="hint">
        En kolay yol: terminalde <code>ant auth login</code> çalıştırıp tarayıcıda Claude Console hesabınla giriş yap; anahtar
        gerekmez. Ya da <code>ANTHROPIC_API_KEY</code> ortam değişkenini ayarla veya anahtarı aşağıya yapıştır.
      </p>
      <label className="field">
        <span>API anahtarı</span>
        <input
          type="password"
          autoComplete="off"
          placeholder="sk-ant-…"
          value={key}
          onChange={(e) => setKey(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && key.trim() && save(key)}
        />
      </label>
      <p className="hint">
        Anahtar yalnızca bu bilgisayarda, <code>~/.config/syntex/settings.json</code> dosyasında (sadece senin okuyabileceğin
        izinlerle) saklanır ve tarayıcıya geri gönderilmez. AI istekleri seçtiğin metni ve makale içeriğini Anthropic'e gönderir;
        kullanım API hesabından ücretlendirilir.
      </p>
      {error && <p className="form-error">{error}</p>}
    </Dialog>
  );
}

// --- Derleme hatası düzeltme -------------------------------------------------------

export interface FixRequest {
  path: string;
  content: string;
  diagnostics: Diagnostic[];
  log?: string;
}

interface FixProps {
  request: FixRequest;
  onApply: (path: string, edits: FixEdit[]) => boolean;
  onOpenSettings: () => void;
  onClose: () => void;
}

export function FixDialog({ request, onApply, onOpenSettings, onClose }: FixProps) {
  const [result, setResult] = useState<{ explanation: string; edits: FixEdit[] } | null>(null);
  const [applyError, setApplyError] = useState<string | null>(null);
  const { busy, error, run } = useAsyncAction();

  const ask = () => run(async () => setResult(await api.aiFix(request)));
  useEffect(() => {
    ask();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const apply = () => {
    if (!result) return;
    if (onApply(request.path, result.edits)) onClose();
    else setApplyError('Dosya bu arada değişmiş; düzeltme uygulanamadı. Yeniden derleyip tekrar dene.');
  };

  const errors = request.diagnostics.filter((d) => d.severity === 'error');

  return (
    <Dialog
      title="Derleme hatasını AI ile düzelt"
      onClose={onClose}
      wide
      footer={
        <>
          <span className="footer-note">Değişiklik editöre uygulanır; Ctrl+Z ile geri alabilir, Ctrl+S ile kaydedip derleyebilirsin.</span>
          <button onClick={onClose}>Vazgeç</button>
          {result && !result.edits.length && (
            <button onClick={ask} disabled={busy}>
              Tekrar dene
            </button>
          )}
          <button className="primary" disabled={busy || !result?.edits.length} onClick={apply}>
            Düzeltmeyi uygula
          </button>
        </>
      }
    >
      <ul className="fix-errors">
        {errors.slice(0, 5).map((d, i) => (
          <li key={i}>
            <span className="loc">
              {d.file ?? request.path}
              {d.line != null && `:${d.line}`}
            </span>{' '}
            {d.message}
          </li>
        ))}
      </ul>
      {busy && <p className="muted ai-busy">Claude hatayı inceliyor…</p>}
      {error && <AiError message={error} onOpenSettings={onOpenSettings} />}
      {result && (
        <>
          <p className="ai-explanation">{result.explanation}</p>
          {result.edits.length === 0 && <p className="muted">Bu dosyada yapılacak bir değişiklik önerilmedi.</p>}
          {result.edits.map((e, i) => (
            <div key={i} className="hunk">
              <div className="hunk-head">
                {request.path}:{e.startLine}
                {e.endLine !== e.startLine && `–${e.endLine}`}
              </div>
              <DiffView before={e.original} after={e.replacement} />
            </div>
          ))}
        </>
      )}
      {applyError && <p className="form-error">{applyError}</p>}
    </Dialog>
  );
}

// --- Yazım asistanı -------------------------------------------------------------

const ACTIONS: { id: RewriteAction; label: string; title: string }[] = [
  { id: 'polish', label: 'Akademik dil', title: 'Anlamı koruyarak akıcılığı ve akademik üslubu iyileştir' },
  { id: 'grammar', label: 'Dilbilgisi', title: 'Yalnızca dilbilgisi, yazım ve noktalama hatalarını düzelt' },
  { id: 'shorten', label: 'Kısalt', title: 'İçerik kaybetmeden yaklaşık %30 kısalt' },
  { id: 'translate', label: 'İngilizceye çevir', title: 'Türkçe metni akademik İngilizceye çevir' },
];

interface AssistProps {
  selection: TextSelection;
  onReplace: (sel: TextSelection, text: string) => boolean;
  onOpenSettings: () => void;
  onClose: () => void;
}

export function AssistDialog({ selection, onReplace, onOpenSettings, onClose }: AssistProps) {
  const [action, setAction] = useState<RewriteAction | null>(null);
  const [instruction, setInstruction] = useState('');
  const [streamed, setStreamed] = useState('');
  const [final, setFinal] = useState<{ text: string; warnings: string[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => () => abort.current?.abort(), []);

  const start = async (a: RewriteAction) => {
    if (a === 'custom' && !instruction.trim()) return;
    abort.current?.abort();
    const ctrl = new AbortController();
    abort.current = ctrl;
    setAction(a);
    setStreamed('');
    setFinal(null);
    setError(null);
    setBusy(true);
    try {
      const events = api.aiRewrite(
        { text: selection.text, action: a, instruction: a === 'custom' ? instruction : undefined, before: selection.before, after: selection.after },
        ctrl.signal,
      );
      for await (const ev of events) {
        if (ev.t === 'delta') setStreamed((s) => s + ev.text);
        else if (ev.t === 'done') setFinal({ text: ev.text, warnings: ev.warnings });
        else if (ev.t === 'error') setError(ev.message);
      }
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setError((e as Error).message);
    } finally {
      if (abort.current === ctrl) setBusy(false);
    }
  };

  const replace = () => {
    if (!final) return;
    if (onReplace(selection, final.text)) onClose();
    else setError('Seçili metin bu arada değişmiş; değişiklik uygulanamadı. Metni yeniden seçip dene.');
  };

  return (
    <Dialog
      title="Yazım asistanı"
      onClose={onClose}
      wide
      footer={
        <>
          <span className="footer-note">
            {selection.text.split(/\s+/).filter(Boolean).length} kelime seçili
          </span>
          <button onClick={onClose}>Kapat</button>
          {final && <button onClick={() => navigator.clipboard.writeText(final.text)}>Kopyala</button>}
          <button className="primary" disabled={!final || busy} onClick={replace}>
            Metni değiştir
          </button>
        </>
      }
    >
      <div className="assist-actions">
        {ACTIONS.map((a) => (
          <button key={a.id} title={a.title} className={action === a.id ? 'active' : ''} disabled={busy} onClick={() => start(a.id)}>
            {a.label}
          </button>
        ))}
      </div>
      <div className="assist-custom">
        <input
          placeholder="Ya da ne istediğini yaz: ör. “ikinci cümleyi daha temkinli yaz”"
          value={instruction}
          onChange={(e) => setInstruction(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && !busy && start('custom')}
        />
        <button disabled={busy || !instruction.trim()} onClick={() => start('custom')}>
          Uygula
        </button>
      </div>

      {error && <AiError message={error} onOpenSettings={onOpenSettings} />}

      {!action && <pre className="diff original">{selection.text}</pre>}
      {action && !final && (
        <pre className="diff streaming">{streamed || <span className="muted">Claude düşünüyor…</span>}</pre>
      )}
      {final && (
        <>
          <DiffView before={selection.text} after={final.text} />
          {final.warnings.length > 0 && (
            <ul className="assist-warnings">
              {final.warnings.map((w, i) => (
                <li key={i}>⚠ {w}</li>
              ))}
            </ul>
          )}
        </>
      )}
      <p className="hint">
        Kısayol: metni seçip <kbd>Ctrl+Shift+A</kbd>. Seçim yoksa imlecin bulunduğu paragraf kullanılır. AI yeni bulgu ya da atıf
        eklememeye yönlendirilir; yine de değişiklikleri okuyarak kabul et.
      </p>
    </Dialog>
  );
}
