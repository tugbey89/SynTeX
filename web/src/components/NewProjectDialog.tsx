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
  const submit = () => {
    if (busy || !name.trim()) return;
    void run(() => onCreate(name.trim(), template));
  };

  return (
    <Dialog
      title="New project"
      onClose={onClose}
      footer={
        <>
          <button onClick={onClose}>Cancel</button>
          <button className="primary" onClick={submit} disabled={busy || !name.trim()}>
            Create
          </button>
        </>
      }
    >
      <label className="field">
        <span>Project name</span>
        <input
          autoFocus
          value={name}
          placeholder="e.g. thesis-chapter-3"
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && submit()}
        />
      </label>
      <label className="field">
        <span>Template</span>
        <select value={template} onChange={(e) => setTemplate(e.target.value)}>
          {templates.map((t) => (
            <option key={t.id} value={t.id}>
              {t.label}
            </option>
          ))}
        </select>
      </label>
      <p className="hint">Start with a general draft; use “Convert to journal” later to turn it into a journal format.</p>
      {error && <p className="form-error">{error}</p>}
    </Dialog>
  );
}
