'use client';

import Link from 'next/link';
import { useEffect, useState, type FormEvent } from 'react';
import { AuthCard } from '@/components/auth-card';
import { Alert, Button, Field } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { PASSWORD_MIN } from '@/lib/rules';

/** Opened from an admin-issued link. The token is in the URL fragment, which never reaches a server log. */
export default function ResetPasswordPage() {
  // undefined while the link is being read; null when the page was opened without a token.
  const [token, setToken] = useState<string | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const value = new URLSearchParams(window.location.hash.slice(1)).get('token');
    if (value) {
      // Read once, then drop it from the address bar and history.
      window.history.replaceState(null, '', window.location.pathname);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- reading the URL fragment is browser-only
      setToken(value);
    } else {
      // React runs effects twice in development: the second run finds the fragment already
      // removed and must not discard the token the first run read.
      setToken((current) => current ?? null);
    }
  }, []);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const password = String(form.get('password'));
    if (password.length < PASSWORD_MIN) {
      setError(`Use at least ${PASSWORD_MIN} characters.`);
      return;
    }
    if (password !== String(form.get('confirm'))) {
      setError('The passwords do not match.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.post('/auth/reset-password', { token, password });
      setDone(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <AuthCard
        title="Password updated"
        lead="You have been signed out everywhere. Sign in with your new password."
      >
        <Link
          href="/login"
          className="inline-flex min-h-[42px] w-full items-center justify-center rounded-[var(--radius-btn)] bg-navy font-semibold text-white"
        >
          Go to sign in
        </Link>
      </AuthCard>
    );
  }

  return (
    <AuthCard
      title="Choose a new password"
      lead="This link works once and expires 30 minutes after it was issued."
    >
      {token === undefined ? null : token === null ? (
        <Alert>This page needs the full link your administrator gave you.</Alert>
      ) : (
        <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
          {error && <Alert>{error}</Alert>}
          <Field
            label="New password"
            name="password"
            type="password"
            autoComplete="new-password"
            required
            hint={`At least ${PASSWORD_MIN} characters.`}
          />
          <Field
            label="Confirm new password"
            name="confirm"
            type="password"
            autoComplete="new-password"
            required
          />
          <Button type="submit" busy={busy} className="mt-1 w-full">
            Set password
          </Button>
        </form>
      )}
    </AuthCard>
  );
}
