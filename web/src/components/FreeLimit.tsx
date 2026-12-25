import { useEffect, useState } from 'react';
import { api, type TranslateSettings } from '../api';
import { clearFreeCaches } from './WordPopup';

/** Read once per session; changed by the form below */
let loaded: Promise<TranslateSettings> | null = null;

const n = (x: number) => x.toLocaleString('en-US');

/**
 * The free translation service's daily limit, and a form to raise it by giving an email address
 * (MyMemory's `de` parameter). Shown at the bottom of the word and passage popups.
 */
export function FreeLimit({ onUpdated }: { onUpdated?: () => void } = {}) {
  const [settings, setSettings] = useState<TranslateSettings | null>(null);
  const [editing, setEditing] = useState(false);
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let live = true;
    loaded ??= api.translateSettings();
    loaded
      .then((s) => live && setSettings(s))
      .catch(() => {
        loaded = null;
      });
    return () => {
      live = false;
    };
  }, []);

  if (!settings) return null;

  const save = async (value: string | null) => {
    setSaving(true);
    setError(null);
    try {
      const s = await api.setTranslateEmail(value);
      loaded = Promise.resolve(s);
      clearFreeCaches();
      setSettings(s);
      setEditing(false);
      onUpdated?.();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  if (!editing) {
    return (
      <div className="free-limit">
        Free translation: {n(settings.email ? settings.limits.withEmail : settings.limits.anonymous)} characters a day
        {' · '}
        <button
          onClick={() => {
            setEmail(settings.email ?? '');
            setEditing(true);
          }}
        >
          {settings.email ? 'Change email' : `Raise to ${n(settings.limits.withEmail)}`}
        </button>
      </div>
    );
  }

  return (
    <form
      className="free-limit-form"
      onSubmit={(e) => {
        e.preventDefault();
        void save(email);
      }}
    >
      <div className="free-limit-note">
        With your email address the free service (MyMemory) allows {n(settings.limits.withEmail)} characters a day instead
        of {n(settings.limits.anonymous)}. It is sent to MyMemory with every free translation, so they can reach you about
        problems; it is kept in SynTeX's settings on this computer.
      </div>
      <div className="free-limit-row">
        <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@university.edu" autoFocus required />
        <button type="submit" className="cite-btn primary" disabled={saving}>
          Save
        </button>
        {settings.email && (
          <button type="button" className="cite-btn" disabled={saving} onClick={() => void save(null)}>
            Remove
          </button>
        )}
        <button type="button" className="cite-btn" onClick={() => setEditing(false)}>
          Cancel
        </button>
      </div>
      {error && <div className="word-error">{error}</div>}
    </form>
  );
}
