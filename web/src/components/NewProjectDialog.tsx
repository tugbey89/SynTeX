import { useState } from 'react';
import { Dialog, useAsyncAction } from './Dialog';

interface Props {
  templates: { id: string; label: string }[];
  onCreate: (name: string, template: string) => Promise<void>;
  onClose: () => void;
}

export function NewProjectDialog({ templates, onCreate, onClose }: Props) {
  const [name, setName] = useState('');
  const [template, setTemplate] = useState(templates[0]?.id ?? 'article');
  const { busy, error, run } = useAsyncAction();
  const submit = () => name.trim() && run(() => onCreate(name.trim(), template));

  return (
    <Dialog
      title="Yeni proje"
      onClose={onClose}
      footer={
        <>
          <button onClick={onClose}>Vazgeç</button>
          <button className="primary" onClick={submit} disabled={busy || !name.trim()}>
            Oluştur
          </button>
        </>
      }
    >
      <label className="field">
        <span>Proje adı</span>
        <input
          autoFocus
          value={name}
          placeholder="ör. tez-bolum-3"
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && submit()}
        />
      </label>
      <label className="field">
        <span>Şablon</span>
        <select value={template} onChange={(e) => setTemplate(e.target.value)}>
          {templates.map((t) => (
            <option key={t.id} value={t.id}>
              {t.label}
            </option>
          ))}
        </select>
      </label>
      <p className="hint">Dergi şablonları 3. adımda eklenecek. Şimdilik taslağı genel bir makale olarak başlat.</p>
      {error && <p className="form-error">{error}</p>}
    </Dialog>
  );
}
