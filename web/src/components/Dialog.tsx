import { useEffect, useRef, useState, type ReactNode } from 'react';

interface DialogProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}

const dialogStack: symbol[] = [];

export function Dialog({ title, onClose, children, footer, wide }: DialogProps) {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const token = Symbol();
    dialogStack.push(token);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (dialogStack[dialogStack.length - 1] !== token) return;
      e.preventDefault();
      closeRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      const i = dialogStack.lastIndexOf(token);
      if (i >= 0) dialogStack.splice(i, 1);
    };
  }, []);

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
  const inFlight = useRef(0);
  const lastRun = useRef(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const run = async (fn: () => Promise<void>) => {
    const id = ++lastRun.current;
    inFlight.current += 1;
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      if (mounted.current && lastRun.current === id) setError((e as Error).message);
    } finally {
      inFlight.current = Math.max(0, inFlight.current - 1);
      if (mounted.current && inFlight.current === 0) setBusy(false);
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

  const submit = () => {
    if (busy || !value.trim()) return;
    void run(() => onSubmit(value.trim()));
  };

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
