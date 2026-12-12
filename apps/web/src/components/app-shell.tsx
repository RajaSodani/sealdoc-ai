'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, type ReactNode } from 'react';
import { useSession } from '@/lib/session';
import { Button, Card, Logo } from './ui';

const NAV = [
  { href: '/', label: 'Library' },
  { href: '/chat', label: 'Chat' },
];

function RailSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1.5">
      <h2 className="label-caps px-2 font-sans text-muted">{title}</h2>
      {children}
    </section>
  );
}

function CreditsCard({ balance }: { balance: number }) {
  return (
    <Card className="p-3.5">
      <p className="label-caps text-muted">Credits left</p>
      <p
        className="mt-0.5 font-serif text-[24px] font-semibold text-ink"
        data-testid="credits-balance"
      >
        {balance.toLocaleString('en-US')}
      </p>
    </Card>
  );
}

/** Signed-in layout: a 280 px left rail and the main area. Under 900 px the rail becomes a top strip. */
export function AppShell({ children }: { children: ReactNode }) {
  const { status, user, logout } = useSession();
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    if (status === 'signed-out') router.replace('/login');
  }, [status, router]);

  if (status !== 'signed-in' || !user) {
    return (
      <div className="grid min-h-screen place-items-center" aria-busy="true">
        <span className="text-muted">Opening your vault…</span>
      </div>
    );
  }

  return (
    <div className="min-h-screen min-[900px]:grid min-[900px]:grid-cols-[280px_1fr]">
      <aside className="flex flex-col gap-5 border-b border-line bg-sunk p-4 min-[900px]:sticky min-[900px]:top-0 min-[900px]:h-screen min-[900px]:border-r min-[900px]:border-b-0 min-[900px]:p-5">
        <div className="flex items-center justify-between">
          <Link href="/" aria-label="SealdocAI home">
            <Logo />
          </Link>
          <span className="min-[900px]:hidden" data-testid="credits-compact">
            <span className="text-[13px] text-muted">Credits </span>
            <span className="font-semibold">{user.credits.balance.toLocaleString('en-US')}</span>
          </span>
        </div>

        <nav aria-label="Main" className="flex gap-1 min-[900px]:flex-col">
          {NAV.map((item) => {
            const active = item.href === '/' ? pathname === '/' : pathname.startsWith(item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? 'page' : undefined}
                className={`rounded-[var(--radius-btn)] px-3 py-2 text-[14.5px] font-semibold transition-colors ${active ? 'bg-card text-navy shadow-[var(--shadow-soft)]' : 'text-muted hover:bg-card hover:text-ink'}`}
              >
                {item.label}
              </Link>
            );
          })}
        </nav>

        <div className="hidden flex-1 flex-col gap-5 overflow-y-auto min-[900px]:flex">
          <RailSection title="Folders">
            <p className="px-2 text-[13.5px] text-muted">Folders you create appear here.</p>
          </RailSection>
          <RailSection title="Labels">
            <p className="px-2 text-[13.5px] text-muted">No labels yet.</p>
          </RailSection>
          <RailSection title="Chats">
            <p className="px-2 text-[13.5px] text-muted">Your recent chats appear here.</p>
          </RailSection>
        </div>

        <div className="hidden flex-col gap-3 min-[900px]:flex">
          <CreditsCard balance={user.credits.balance} />
          <div className="flex items-center justify-between gap-2">
            <span
              className="truncate text-[13px] text-muted"
              title={user.email}
              data-testid="signed-in-email"
            >
              {user.email}
            </span>
            <Button
              variant="ghost"
              className="min-h-[36px] shrink-0 px-2.5 text-[13px] whitespace-nowrap"
              onClick={() => void logout()}
            >
              Sign out
            </Button>
          </div>
        </div>
      </aside>

      <main className="min-w-0 p-5 min-[900px]:p-10">
        <div className="mx-auto max-w-5xl animate-rise">{children}</div>
        <div className="mt-10 flex justify-end min-[900px]:hidden">
          <Button variant="secondary" onClick={() => void logout()}>
            Sign out
          </Button>
        </div>
      </main>
    </div>
  );
}
