import { TARGET_LANGUAGES, languageName } from '../../../shared/languages.ts';
import { setTranslateTarget, useTranslateTarget } from '../lib/pdfTranslate';

/** The language PDF text is translated into; the choice is remembered. */
export function TargetLanguageSelect() {
  const target = useTranslateTarget();
  return (
    <select value={target} onChange={(e) => setTranslateTarget(e.target.value)} aria-label="Translate into" title="Translate into">
      {TARGET_LANGUAGES.map(([code, name]) => (
        <option key={code} value={code}>
          {name}
        </option>
      ))}
    </select>
  );
}

/** "English → [Turkish]" at the top of the popups: the language detected, and the one to translate into */
export function LanguageBar({ source, loading }: { source: string | null; loading: boolean }) {
  return (
    <div className="lang-bar">
      <span title="Detected automatically">{source ? languageName(source) : loading ? 'Detecting…' : 'Unknown language'}</span>
      <span aria-hidden="true">→</span>
      <TargetLanguageSelect />
    </div>
  );
}
