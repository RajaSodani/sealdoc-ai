'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useId, useState, type ReactNode } from 'react';
import { api } from '@/lib/api';
import { folderPath, LibraryProvider, useLibrary } from '@/lib/library';
import { useSession } from '@/lib/session';
import { FormDialog, TextDialog, TextInput } from './dialog';
import { Button, Card, Logo } from './ui';

const LABEL_COLORS = [
  { value: '#64748b', name: 'Slate' },
  { value: '#1e3a5f', name: 'Navy' },
  { value: '#2f7d5b', name: 'Green' },
  { value: '#b7791f', name: 'Gold' },
  { value: '#a23b3b', name: 'Red' },
  { value: '#6b46c1', name: 'Purple' },
  { value: '#2b6cb0', name: 'Blue' },
  { value: '#c05621', name: 'Orange' },
];

const NAV = [
  { href: '/', label: 'Library' },
  { href: '/chat', label: 'Chat' },
];
const ADMIN_NAV = { href: '/admin', label: 'Admin' };

const railItem = (active: boolean) =>
  `w-full truncate rounded-[var(--radius-btn)] px-2 py-1 text-left text-[13.5px] transition-colors ${active ? 'bg-card font-semibold text-navy shadow-[var(--shadow-soft)]' : 'text-muted hover:bg-card hover:text-ink'}`;

function FoldersRail() {
  const { folders, folderFilter, setFolderFilter, refresh } = useLibrary();
  const router = useRouter();
  const [creating, setCreating] = useState(false);
  const open = (id: string | null | undefined) => {
    setFolderFilter(id);
    router.push('/');
  };
  const parentId = typeof folderFilter === 'string' ? folderFilter : null;
  return (
    <RailSection title="Folders">
      <button
        type="button"
        className={railItem(folderFilter === undefined)}
        onClick={() => open(undefined)}
      >
        All documents
      </button>
      {folders.map((f) => (
        <button
          key={f.id}
          type="button"
          className={railItem(folderFilter === f.id)}
          title={folderPath(folders, f.id)}
          onClick={() => open(f.id)}
        >
          {folderPath(folders, f.id)}
        </button>
      ))}
      <button
        type="button"
        className="px-2 text-left text-[13px] font-semibold text-navy hover:underline"
        onClick={() => setCreating(true)}
      >
        + New folder{parentId ? ' here' : ''}
      </button>
      {creating && (
        <TextDialog
          title="New folder"
          description={
            parentId ? (
              <>
                Inside <strong className="text-ink">{folderPath(folders, parentId)}</strong>
              </>
            ) : (
              'At the top of your library.'
            )
          }
          label="Folder name"
          placeholder="For example: Tax 2026"
          submitLabel="Create folder"
          maxLength={120}
          onClose={() => setCreating(false)}
          onSubmit={async (name) => {
            await api.post('/library/folders', { name, parentId });
            await refresh();
          }}
        />
      )}
    </RailSection>
  );
}

function LabelsRail() {
  const { labels, labelFilter, setLabelFilter, refresh } = useLibrary();
  const router = useRouter();
  const [creating, setCreating] = useState(false);
  return (
    <RailSection title="Labels">
      {labels.map((l) => (
        <button
          key={l.id}
          type="button"
          className={railItem(labelFilter === l.id)}
          onClick={() => {
            setLabelFilter(labelFilter === l.id ? null : l.id);
            router.push('/');
          }}
        >
          <span
            aria-hidden
            className="mr-2 inline-block size-2.5 rounded-full"
            style={{ background: l.color }}
          />
          {l.name}
        </button>
      ))}
      <button
        type="button"
        className="px-2 text-left text-[13px] font-semibold text-navy hover:underline"
        onClick={() => setCreating(true)}
      >
        + New label
      </button>
      {creating && (
        <NewLabelDialog
          onClose={() => setCreating(false)}
          onCreated={async () => {
            await refresh();
          }}
        />
      )}
    </RailSection>
  );
}

function NewLabelDialog({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: () => Promise<void>;
}) {
  const [name, setName] = useState('');
  const [color, setColor] = useState(LABEL_COLORS[0]?.value ?? '#64748b');
  const [touched, setTouched] = useState(false);
  const nameId = useId();
  return (
    <FormDialog
      title="New label"
      description="Labels let you tag documents across folders."
      submitLabel="Create label"
      onClose={onClose}
      onSubmit={async () => {
        setTouched(true);
        if (!name.trim()) return 'Enter a label name.';
        await api.post('/library/labels', { name: name.trim(), color });
        await onCreated();
      }}
    >
      <TextInput
        id={nameId}
        label="Label name"
        value={name}
        onChange={setName}
        placeholder="For example: Contracts"
        maxLength={60}
        invalid={touched && !name.trim()}
        autoFocus
      />
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1.5 text-[13.5px] font-semibold text-ink">Colour</legend>
        <div className="flex flex-wrap gap-2">
          {LABEL_COLORS.map((c) => (
            <label
              key={c.value}
              className="grid size-9 cursor-pointer place-items-center rounded-full has-[:checked]:ring-2 has-[:checked]:ring-navy has-[:checked]:ring-offset-2 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-gold"
              title={c.name}
            >
              <input
                type="radio"
                name="label-color"
                value={c.value}
                checked={color === c.value}
                onChange={() => setColor(c.value)}
                className="sr-only"
                aria-label={c.name}
              />
              <span aria-hidden className="size-7 rounded-full" style={{ background: c.value }} />
            </label>
          ))}
        </div>
      </fieldset>
      <p className="flex items-center gap-2 text-[13px] text-muted">
        Preview:
        <span className="inline-flex items-center gap-1.5 rounded-full bg-sunk px-2.5 py-0.5 text-[12.5px] font-semibold text-ink">
          <span aria-hidden className="size-2.5 rounded-full" style={{ background: color }} />
          {name.trim() || 'Label'}
        </span>
      </p>
    </FormDialog>
  );
}

function ChatsRail() {
  const { conversations } = useLibrary();
  const pathname = usePathname();
  if (conversations.length === 0) {
    return (
      <RailSection title="Chats">
        <p className="px-2 text-[13.5px] text-muted">Your recent chats appear here.</p>
      </RailSection>
    );
  }
  return (
    <RailSection title="Chats">
      {conversations.slice(0, 12).map((c) => (
        <Link key={c.id} href={`/chat/${c.id}`} className={railItem(pathname === `/chat/${c.id}`)}>
          {c.title ?? 'New chat'}
        </Link>
      ))}
    </RailSection>
  );
}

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
    <LibraryProvider>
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
            {[...NAV, ...(user.role === 'admin' ? [ADMIN_NAV] : [])].map((item) => {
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
            <FoldersRail />
            <LabelsRail />
            <ChatsRail />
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
          <div className="mx-auto max-w-6xl animate-rise">{children}</div>
          <div className="mt-10 flex justify-end min-[900px]:hidden">
            <Button variant="secondary" onClick={() => void logout()}>
              Sign out
            </Button>
          </div>
        </main>
      </div>
    </LibraryProvider>
  );
}
