import { useEffect, useRef, useState, type ReactNode } from 'react';

interface DialogProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}

export function Dialog({ title, onClose, children, footer, wide }: DialogProps) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`dialog ${wide ? 'wide' : ''}`} role="dialog" aria-label={title}>
        <div className="dialog-title">{title}</div>
        <div className="dialog-body">{children}</div>
        {footer && <div className="dialog-footer">{footer}</div>}
      </div>
    </div>
  );
}

/** Small helper that shows errors and tracks the busy state. */
export function useAsyncAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, setError, run };
}

interface PromptProps {
  title: string;
  label: string;
  initial?: string;
  placeholder?: string;
  hint?: string;
  confirmLabel: string;
  onSubmit: (value: string) => Promise<void>;
  onClose: () => void;
}

export function PromptDialog({ title, label, initial = '', placeholder, hint, confirmLabel, onSubmit, onClose }: PromptProps) {
  const [value, setValue] = useState(initial);
  const { busy, error, run } = useAsyncAction();
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const el = input.current!;
    el.focus();
    // Select the part before the extension: "intro.tex" → "intro"
    const dot = initial.lastIndexOf('.');
    const slash = initial.lastIndexOf('/');
    el.setSelectionRange(slash + 1, dot > slash ? dot : initial.length);
  }, [initial]);

  const submit = () => value.trim() && run(() => onSubmit(value.trim()));

  return (
    <Dialog
      title={title}
      onClose={onClose}
      footer={
        <>
          <button onClick={onClose}>Cancel</button>
          <button className="primary" onClick={submit} disabled={busy || !value.trim()}>
            {confirmLabel}
          </button>
        </>
      }
    >
      <label className="field">
        <span>{label}</span>
        <input
          ref={input}
          value={value}
          placeholder={placeholder}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && submit()}
        />
      </label>
      {hint && <p className="hint">{hint}</p>}
      {error && <p className="form-error">{error}</p>}
    </Dialog>
  );
}

interface ConfirmProps {
  title: string;
  message: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => Promise<void>;
  onClose: () => void;
}

export function ConfirmDialog({ title, message, confirmLabel, danger, onConfirm, onClose }: ConfirmProps) {
  const { busy, error, run } = useAsyncAction();
  return (
    <Dialog
      title={title}
      onClose={onClose}
      footer={
        <>
          <button onClick={onClose}>Cancel</button>
          <button className={danger ? 'danger' : 'primary'} onClick={() => run(onConfirm)} disabled={busy} autoFocus>
            {confirmLabel}
          </button>
        </>
      }
    >
      <div>{message}</div>
      {error && <p className="form-error">{error}</p>}
    </Dialog>
  );
}
