'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { AuthCard } from '@/components/auth-card';
import { Alert, Button, Field } from '@/components/ui';
import { ApiError, errorMessage } from '@/lib/api';
import { PASSWORD_MIN } from '@/lib/rules';
import { useSession } from '@/lib/session';

export default function RegisterPage() {
  const { register, status } = useSession();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (status === 'signed-in') router.replace('/');
  }, [status, router]);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const email = String(form.get('email'));
    const password = String(form.get('password'));
    const confirm = String(form.get('confirm'));
    const problems: Record<string, string> = {};
    if (!email.includes('@')) problems.email = 'Enter a valid email address.';
    if (password.length < PASSWORD_MIN)
      problems.password = `Use at least ${PASSWORD_MIN} characters.`;
    if (password !== confirm) problems.confirm = 'The passwords do not match.';
    setFields(problems);
    if (Object.keys(problems).length > 0) return;

    setBusy(true);
    setError(null);
    try {
      await register(email, password);
      router.replace('/');
    } catch (err) {
      if (err instanceof ApiError && err.code === 'invalid_request') {
        const bad = (err.body.fields as string[] | undefined) ?? [];
        setFields(
          Object.fromEntries(
            bad.map((f) => [
              f,
              f === 'email'
                ? 'Enter a valid email address.'
                : `Use ${PASSWORD_MIN} to 128 characters.`,
            ]),
          ),
        );
      }
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthCard
      title="Create your account"
      lead="Your files and chats are encrypted with a key that belongs to your account alone."
      footer={
        <>
          Already have an account?{' '}
          <Link
            href="/login"
            className="font-semibold text-navy underline-offset-4 hover:underline"
          >
            Sign in
          </Link>
        </>
      }
    >
      <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
        {error && <Alert>{error}</Alert>}
        <Field
          label="Email"
          name="email"
          type="email"
          autoComplete="email"
          required
          error={fields.email}
        />
        <Field
          label="Password"
          name="password"
          type="password"
          autoComplete="new-password"
          required
          hint={`At least ${PASSWORD_MIN} characters. A short sentence works well.`}
          error={fields.password}
        />
        <Field
          label="Confirm password"
          name="confirm"
          type="password"
          autoComplete="new-password"
          required
          error={fields.confirm}
        />
        <Button type="submit" busy={busy} className="mt-1 w-full">
          Create account
        </Button>
      </form>
    </AuthCard>
  );
}
