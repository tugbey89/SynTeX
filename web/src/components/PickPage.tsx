import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { showPicker } from '../lib/picker';
import { keys } from '../lib/platform';

/**
 * The page the desktop app opens in the system browser to choose from Google Drive (see
 * lib/picker.ts): it runs Google's Picker here, where the user is signed in to Google, and reports
 * the choice back to SynTeX.
 */
export function PickPage({ id }: { id: string }) {
  const [state, setState] = useState<'loading' | 'ready' | 'picking' | 'done' | 'cancelled' | 'error'>('loading');
  const [error, setError] = useState('');
  const [email, setEmail] = useState<string | null>(null);
  const [kind, setKind] = useState<'folder' | 'files'>('folder');
  const request = useRef<{ kind: 'folder' | 'files'; parent?: string } | null>(null);
  const started = useRef(false);

  const fail = (e: unknown) => {
    setError((e as Error).message);
    setState('error');
  };

  const pick = async () => {
    if (!request.current) return;
    setState('picking');
    try {
      const docs = await showPicker(request.current.kind, request.current.parent);
      await api.googlePickFinish(id, docs);
      setState(docs.length ? 'done' : 'cancelled');
      if (docs.length) window.close(); // only works if the browser lets the page close its tab
    } catch (e) {
      fail(e);
    }
  };

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    Promise.all([api.googlePickRequest(id), api.googleStatus()])
      .then(([r, s]) => {
        request.current = r;
        setKind(r.kind);
        setEmail(s.email);
        setState('ready');
        return pick();
      })
      .catch(fail);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const what = kind === 'folder' ? 'the shared project folder' : 'the project\'s files';
  return (
    <main className="pick-page">
      <h2>SynTeX · Google Drive</h2>
      {state === 'loading' && <p className="muted">Loading…</p>}
      {(state === 'ready' || state === 'picking') && (
        <>
          <p>Choose {what} in Google's window.</p>
          {kind === 'files' && (
            <p className="hint">
              Select everything in the folder ({keys('Ctrl+A')}), subfolders included, and press Select. Google only lets SynTeX open
              files you choose; SynTeX asks again for files inside subfolders.
            </p>
          )}
          {email && (
            <p className="hint">
              SynTeX is connected as <b>{email}</b>. If Google shows another account, switch to this one.
            </p>
          )}
          {state === 'ready' && (
            <button className="primary" onClick={() => void pick()}>
              Choose from Google Drive…
            </button>
          )}
        </>
      )}
      {state === 'done' && <p><b>Done.</b> You can close this tab and go back to SynTeX.</p>}
      {state === 'cancelled' && <p>Cancelled. You can close this tab and try again from SynTeX.</p>}
      {state === 'error' && (
        <>
          <p className="form-error">{error}</p>
          <p className="hint">Close this tab and try again from SynTeX.</p>
        </>
      )}
    </main>
  );
}
