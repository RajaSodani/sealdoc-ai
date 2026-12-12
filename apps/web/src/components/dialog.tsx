'use client';

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { errorMessage } from '@/lib/api';
import { Alert, Button } from './ui';

/**
 * A modal window on the native <dialog> element: it keeps keyboard focus inside, closes
 * on Escape or a click outside, and gives focus back to whatever opened it. It opens
 * when mounted, so render it only while it should show: `{open && <Modal …/>}`.
 */
export function Modal({
  title,
  description,
  onClose,
  children,
  wide = false,
}: {
  title: string;
  description?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const opener = document.activeElement as HTMLElement | null;
    if (!dialog.open) dialog.showModal();
    dialog.querySelector<HTMLElement>('[data-autofocus]')?.focus();
    return () => {
      if (dialog.open) dialog.close();
      opener?.focus?.();
    };
  }, []);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      aria-describedby={description ? descId : undefined}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
      className={`m-auto w-[min(92vw,var(--w))] animate-rise rounded-[var(--radius-card)] border border-line bg-card p-0 text-ink shadow-[0_24px_60px_rgba(15,23,42,0.25)] backdrop:bg-[rgba(15,23,42,0.45)] backdrop:backdrop-blur-[2px]`}
      style={{ ['--w' as string]: wide ? '760px' : '460px' }}
    >
      <div className="flex flex-col gap-4 p-6">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 id={titleId} className="text-[20px]">
              {title}
            </h2>
            {description && (
              <div id={descId} className="mt-1 text-[14px] text-muted">
                {description}
              </div>
            )}
          </div>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="-mt-1 -mr-2 grid size-9 shrink-0 place-items-center rounded-[var(--radius-btn)] text-[20px] text-muted hover:bg-sunk hover:text-ink"
          >
            ×
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}

/**
 * A modal with a form: fields go in `children`, the buttons come with it. `onSubmit`
 * returns a message to keep the window open with that message (a check that failed), or
 * nothing to close it. API errors are shown in plain language without closing.
 */
export function FormDialog({
  title,
  description,
  submitLabel,
  danger = false,
  wide = false,
  onSubmit,
  onClose,
  children,
}: {
  title: string;
  description?: ReactNode;
  submitLabel: string;
  danger?: boolean;
  wide?: boolean;
  /** Return a message to keep the window open and show it; anything else closes it. */
  onSubmit: () => unknown;
  onClose: () => void;
  children?: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const problem = await onSubmit();
      if (typeof problem === 'string' && problem) setError(problem);
      else onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={title} description={description} onClose={onClose} wide={wide}>
      <form className="flex flex-col gap-4" onSubmit={(e) => void submit(e)} noValidate>
        {children}
        {error && <Alert>{error}</Alert>}
        <div className="flex flex-wrap justify-end gap-2 pt-1">
          <Button type="button" variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant={danger ? 'danger' : 'primary'}
            busy={busy}
            data-autofocus={children ? undefined : true}
          >
            {submitLabel}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/** A yes-or-no question before something that cannot be undone easily. */
export function ConfirmDialog({
  title,
  description,
  confirmLabel,
  danger = true,
  onConfirm,
  onClose,
}: {
  title: string;
  description: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => Promise<unknown> | unknown;
  onClose: () => void;
}) {
  return (
    <FormDialog
      title={title}
      description={description}
      submitLabel={confirmLabel}
      danger={danger}
      onClose={onClose}
      onSubmit={async () => {
        await onConfirm();
      }}
    />
  );
}

/** A modal asking for one line of text, such as a name. */
export function TextDialog({
  title,
  description,
  label,
  initial = '',
  placeholder,
  submitLabel,
  maxLength = 200,
  onSubmit,
  onClose,
}: {
  title: string;
  description?: ReactNode;
  label: string;
  initial?: string;
  placeholder?: string;
  submitLabel: string;
  maxLength?: number;
  onSubmit: (value: string) => Promise<unknown> | unknown;
  onClose: () => void;
}) {
  const [value, setValue] = useState(initial);
  const [touched, setTouched] = useState(false);
  const inputId = useId();
  const empty = value.trim() === '';
  return (
    <FormDialog
      title={title}
      description={description}
      submitLabel={submitLabel}
      onClose={onClose}
      onSubmit={async () => {
        setTouched(true);
        if (empty) return `Enter ${label.toLowerCase()}.`;
        if (value.trim() === initial.trim()) return;
        await onSubmit(value.trim());
      }}
    >
      <TextInput
        id={inputId}
        label={label}
        value={value}
        placeholder={placeholder}
        maxLength={maxLength}
        invalid={touched && empty}
        onChange={setValue}
        autoFocus
      />
    </FormDialog>
  );
}

/** A labelled input for dialogs. */
export function TextInput({
  id,
  label,
  value,
  onChange,
  hint,
  invalid = false,
  autoFocus = false,
  ...rest
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  hint?: string;
  invalid?: boolean;
  autoFocus?: boolean;
  placeholder?: string | undefined;
  maxLength?: number;
  type?: string;
  inputMode?: 'numeric' | 'decimal' | 'text';
  readOnly?: boolean;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-[13.5px] font-semibold text-ink">
        {label}
      </label>
      <input
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={invalid || undefined}
        aria-describedby={hint ? `${id}-hint` : undefined}
        data-autofocus={autoFocus || undefined}
        className={`min-h-[42px] rounded-[var(--radius-btn)] border bg-card px-3 text-[15px] text-ink placeholder:text-muted/70 ${invalid ? 'border-bad' : 'border-line'}`}
        {...rest}
      />
      {hint && (
        <p id={`${id}-hint`} className="text-[13px] text-muted">
          {hint}
        </p>
      )}
    </div>
  );
}
