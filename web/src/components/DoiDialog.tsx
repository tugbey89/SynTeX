import { useEffect, useRef, useState } from 'react';
import { normalizeDoi, type BibEntry } from '../../../shared/bibtex.ts';
import { api, type DoiResult } from '../api';
import { Dialog, useAsyncAction } from './Dialog';

interface Props {
  bibFiles: string[];
  /** Projedeki tüm .bib girdileri (kaydedilmemiş değişiklikler dahil). */
  entries: { file: string; entry: BibEntry }[];
  canCite: boolean;
  onAdd: (bibPath: string, bibtex: string, key: string, cite: boolean) => Promise<void>;
  onCite: (key: string) => void;
  onClose: () => void;
}

export function DoiDialog({ bibFiles, entries, canCite, onAdd, onCite, onClose }: Props) {
  const [doi, setDoi] = useState('');
  const [target, setTarget] = useState(bibFiles[0] ?? 'refs.bib');
  const [result, setResult] = useState<DoiResult | null>(null);
  const { busy, error, setError, run } = useAsyncAction();
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => input.current?.focus(), []);

  const normalized = normalizeDoi(doi);
  const duplicate = normalized
    ? entries.find((e) => e.entry.fields.doi?.value.toLowerCase() === normalized.toLowerCase())
    : undefined;

  const fetchIt = () =>
    run(async () => {
      setResult(null);
      if (!normalized) throw new Error('Geçerli bir DOI değil. Örnek: 10.1103/PhysRev.47.777 veya https://doi.org/…');
      if (duplicate) return;
      setResult(await api.doi(normalized, entries.map((e) => e.entry.key)));
    });

  const add = (cite: boolean) => result && run(() => onAdd(target, result.bibtex, result.key, cite).then(onClose));

  return (
    <Dialog
      title="DOI'den kaynak ekle"
      onClose={onClose}
      wide
      footer={
        result ? (
          <>
            <button onClick={onClose}>Vazgeç</button>
            <button onClick={() => add(false)} disabled={busy}>
              {target} dosyasına ekle
            </button>
            {canCite && (
              <button className="primary" onClick={() => add(true)} disabled={busy}>
                Ekle ve atıf yap
              </button>
            )}
          </>
        ) : (
          <>
            <button onClick={onClose}>Kapat</button>
            <button className="primary" onClick={fetchIt} disabled={busy || !doi.trim()}>
              {busy ? 'Getiriliyor…' : 'Getir'}
            </button>
          </>
        )
      }
    >
      <label className="field">
        <span>DOI veya doi.org bağlantısı</span>
        <input
          ref={input}
          value={doi}
          placeholder="10.1103/PhysRev.47.777"
          onChange={(e) => {
            setDoi(e.target.value);
            setResult(null);
            setError(null);
          }}
          onKeyDown={(e) => e.key === 'Enter' && !result && fetchIt()}
        />
      </label>
      {bibFiles.length > 1 && (
        <label className="field">
          <span>Hedef .bib dosyası</span>
          <select value={target} onChange={(e) => setTarget(e.target.value)}>
            {bibFiles.map((b) => (
              <option key={b}>{b}</option>
            ))}
          </select>
        </label>
      )}
      {bibFiles.length === 0 && <p className="hint">Projede .bib dosyası yok; refs.bib oluşturulacak.</p>}

      {duplicate && (
        <div className="notice">
          Bu DOI zaten <b>{duplicate.file}</b> içinde <code>{duplicate.entry.key}</code> anahtarıyla kayıtlı.{' '}
          {canCite && (
            <button
              className="link"
              onClick={() => {
                onCite(duplicate.entry.key);
                onClose();
              }}
            >
              Atıf yap
            </button>
          )}
        </div>
      )}
      {error && <p className="form-error">{error}</p>}
      {result && (
        <>
          <p className="hint">
            Anahtar: <code>{result.key}</code>. Ekledikten sonra metinde <code>\cite{`{${result.key}}`}</code> ile atıf
            yapabilirsin.
          </p>
          <pre className="snippet">{result.bibtex}</pre>
        </>
      )}
    </Dialog>
  );
}
