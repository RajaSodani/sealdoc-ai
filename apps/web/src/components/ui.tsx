import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode } from 'react';

export function Logo({ compact = false }: { compact?: boolean }) {
  return (
    <span className="inline-flex items-center gap-2">
      <span
        aria-hidden
        className="grid size-8 place-items-center rounded-[var(--radius-btn)] bg-navy font-serif text-[15px] font-semibold text-white"
      >
        S
      </span>
      {!compact && (
        <span className="font-serif text-[18px] font-semibold text-ink">
          Sealdoc<span className="text-gold-ink">AI</span>
        </span>
      )}
    </span>
  );
}

export function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={`rounded-[var(--radius-card)] border border-line bg-card shadow-[var(--shadow-soft)] ${className}`}
    >
      {children}
    </div>
  );
}

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  busy?: boolean;
};

export function Button({
  variant = 'primary',
  busy = false,
  className = '',
  children,
  disabled,
  ...rest
}: ButtonProps) {
  const styles = {
    primary: 'bg-navy text-white hover:bg-navy-dark',
    secondary: 'border border-line bg-card text-ink hover:bg-sunk',
    ghost: 'text-muted hover:bg-sunk hover:text-ink',
    danger: 'bg-bad text-white hover:bg-bad/90',
  }[variant];
  return (
    <button
      {...rest}
      disabled={disabled ?? busy}
      aria-busy={busy || undefined}
      className={`inline-flex min-h-[42px] items-center justify-center gap-2 rounded-[var(--radius-btn)] px-4 text-[14.5px] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${styles} ${className}`}
    >
      {busy && (
        <span
          aria-hidden
          className="size-3.5 animate-spin rounded-full border-2 border-current border-r-transparent"
        />
      )}
      {children}
    </button>
  );
}

type FieldProps = InputHTMLAttributes<HTMLInputElement> & {
  label: string;
  hint?: string;
  error?: string | undefined;
};

export function Field({ label, hint, error, id, ...rest }: FieldProps) {
  const inputId = id ?? rest.name;
  const describedBy = error ? `${inputId}-error` : hint ? `${inputId}-hint` : undefined;
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={inputId} className="text-[13.5px] font-semibold text-ink">
        {label}
      </label>
      <input
        id={inputId}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        className={`min-h-[42px] rounded-[var(--radius-btn)] border bg-card px-3 text-[15px] text-ink placeholder:text-muted/70 ${error ? 'border-bad' : 'border-line'}`}
        {...rest}
      />
      {error ? (
        <p id={`${inputId}-error`} className="text-[13px] text-bad">
          {error}
        </p>
      ) : hint ? (
        <p id={`${inputId}-hint`} className="text-[13px] text-muted">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

export function Alert({
  children,
  tone = 'bad',
}: {
  children: ReactNode;
  tone?: 'bad' | 'ok' | 'info';
}) {
  const styles = {
    bad: 'border-bad/30 bg-bad/5 text-bad',
    ok: 'border-ok/30 bg-ok/5 text-ok',
    info: 'border-info/30 bg-info/5 text-info',
  }[tone];
  return (
    <div
      role={tone === 'bad' ? 'alert' : 'status'}
      className={`rounded-[var(--radius-btn)] border px-3 py-2 text-[14px] ${styles}`}
    >
      {children}
    </div>
  );
}

export function Pill({
  children,
  tone = 'navy',
}: {
  children: ReactNode;
  tone?: 'ok' | 'gold' | 'bad' | 'navy';
}) {
  const styles = {
    ok: 'bg-ok/10 text-ok',
    gold: 'bg-gold/15 text-gold-ink',
    bad: 'bg-bad/10 text-bad',
    navy: 'bg-navy/10 text-navy',
  }[tone];
  return (
    <span
      className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[12px] font-semibold ${styles}`}
    >
      {children}
    </span>
  );
}
