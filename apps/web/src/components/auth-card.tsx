import Link from 'next/link';
import type { ReactNode } from 'react';
import { Card, Logo } from './ui';

/** Centered card used by the sign-in, registration and reset pages. */
export function AuthCard({
  title,
  lead,
  children,
  footer,
}: {
  title: string;
  lead: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center px-4 py-10">
      <div className="w-full max-w-[420px] animate-rise">
        <div className="mb-6 flex justify-center">
          <Link href="/" aria-label="SealdocAI home">
            <Logo />
          </Link>
        </div>
        <Card className="p-7">
          <h1 className="text-[24px]">{title}</h1>
          <p className="mt-1 mb-6 text-muted">{lead}</p>
          {children}
        </Card>
        {footer && <div className="mt-5 text-center text-[14px] text-muted">{footer}</div>}
        <p className="mt-8 text-center text-[12.5px] text-muted">
          Every document is encrypted with a key unique to your account.
        </p>
      </div>
    </main>
  );
}
