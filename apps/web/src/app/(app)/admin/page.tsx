'use client';

import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { ConfirmDialog, FormDialog, Modal, TextInput } from '@/components/dialog';
import { Alert, Button, Card, Pill } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import {
  costPerCredit,
  creditCost,
  formatUsd,
  providerCost,
  tokensPerCredit,
  TYPICAL,
} from '@/lib/credits';
import { formatBytes } from '@/lib/format';
import { useSession } from '@/lib/session';

interface AdminUser {
  id: string;
  email: string;
  role: 'user' | 'admin';
  status: 'active' | 'suspended';
  credits: { balance: number; reserved: number };
  documents: number;
  storageBytes: number;
  lastLoginAt: string | null;
  createdAt: string;
}
interface AdminModel {
  id: string;
  provider: string;
  displayName: string;
  multiplier: number;
  creditsPer1kInput: number;
  creditsPer1kOutput: number;
  costPer1mInputUsd: number | null;
  costPer1mOutputUsd: number | null;
  isDefault: boolean;
  enabled: boolean;
  /** The server has an API key for this model's provider. */
  ready: boolean;
}
interface Usage {
  days: number;
  users: number;
  activeUsers: number;
  documents: number;
  storageBytes: number;
  answers: number;
  byModel: {
    model: string;
    credits: number;
    inputTokens: number;
    outputTokens: number;
    calls: number;
  }[];
}
interface AuditEntry {
  id: string;
  action: string;
  actorId: string | null;
  targetType: string | null;
  targetId: string | null;
  createdAt: string;
}

const TABS = ['Users', 'Usage', 'Models', 'Audit log'] as const;
type Tab = (typeof TABS)[number];

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <Card className="p-4">
      <p className="label-caps text-muted">{label}</p>
      <p className="mt-1 font-serif text-[24px] font-semibold">{value}</p>
    </Card>
  );
}

type UserDialog = { kind: 'credits' | 'reset' | 'status' | 'role'; user: AdminUser };

/** Add or remove credits, with an optional note for the ledger. */
function CreditsDialog({
  user,
  onClose,
  onDone,
}: {
  user: AdminUser;
  onClose: () => void;
  onDone: (text: string) => Promise<void>;
}) {
  const [direction, setDirection] = useState<'add' | 'remove'>('add');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  // One id per window: pressing the button twice never adds the credits twice.
  const [requestId] = useState(() => crypto.randomUUID());
  const amountId = useId();
  const noteId = useId();
  const n = Number(amount.replace(/[,\s]/g, ''));
  const valid = amount.trim() !== '' && Number.isInteger(n) && n > 0 && n <= 1_000_000;
  const signed = direction === 'add' ? n : -n;
  const free = user.credits.balance - user.credits.reserved;
  return (
    <FormDialog
      title="Change credits"
      description={
        <>
          <strong className="text-ink">{user.email}</strong> has{' '}
          {user.credits.balance.toLocaleString('en-US')} credits.
        </>
      }
      submitLabel={direction === 'add' ? 'Add credits' : 'Remove credits'}
      danger={direction === 'remove'}
      onClose={onClose}
      onSubmit={async () => {
        if (!valid) return 'Enter a whole number from 1 to 1,000,000.';
        if (direction === 'remove' && n > free)
          return `Only ${free.toLocaleString('en-US')} credits can be removed right now.`;
        await api.post(`/admin/users/${user.id}/credits`, {
          amount: signed,
          requestId,
          ...(note.trim() ? { note: note.trim() } : {}),
        });
        await onDone(`Credits updated for ${user.email}.`);
      }}
    >
      <fieldset className="flex gap-2">
        <legend className="sr-only">Add or remove</legend>
        {(['add', 'remove'] as const).map((d) => (
          <label
            key={d}
            className="flex min-h-[40px] flex-1 cursor-pointer items-center justify-center rounded-[var(--radius-btn)] border border-line text-[14px] font-semibold text-muted has-[:checked]:border-navy has-[:checked]:bg-navy/5 has-[:checked]:text-navy has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-gold"
          >
            <input
              type="radio"
              name="credit-direction"
              className="sr-only"
              checked={direction === d}
              onChange={() => setDirection(d)}
            />
            {d === 'add' ? 'Add' : 'Remove'}
          </label>
        ))}
      </fieldset>
      <TextInput
        id={amountId}
        label="Amount"
        value={amount}
        onChange={setAmount}
        inputMode="numeric"
        placeholder="500"
        invalid={amount.trim() !== '' && !valid}
        hint={
          valid
            ? `New balance: ${(user.credits.balance + signed).toLocaleString('en-US')}`
            : 'Whole credits, up to 1,000,000.'
        }
        autoFocus
      />
      <TextInput
        id={noteId}
        label="Note (optional)"
        value={note}
        onChange={setNote}
        maxLength={200}
        placeholder="For example: Pilot top-up"
        hint="Saved in the credit ledger."
      />
    </FormDialog>
  );
}

/** Creates a one-time password reset link, then shows it for the admin to share. */
function ResetLinkDialog({ user, onClose }: { user: AdminUser; onClose: () => void }) {
  const [url, setUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const created = useRef(false);
  const linkId = useId();
  if (!url) {
    return (
      <ConfirmDialog
        title="Create a reset link?"
        description={
          <>
            A one-time link lets <strong className="text-ink">{user.email}</strong> choose a new
            password. It works for 30 minutes, and any older link stops working.
          </>
        }
        confirmLabel="Create link"
        danger={false}
        // After the link is made, this view gives way to the link view instead of closing.
        onClose={() => {
          if (!created.current) onClose();
        }}
        onConfirm={async () => {
          const res = await api.post<{ url: string }>(`/admin/users/${user.id}/reset-link`);
          created.current = true;
          setUrl(res.url);
        }}
      />
    );
  }
  return (
    <Modal
      title="Reset link ready"
      description={
        <>
          Send it to <strong className="text-ink">{user.email}</strong> directly, not by a shared
          channel. It works once, for 30 minutes.
        </>
      }
      onClose={onClose}
    >
      <TextInput id={linkId} label="Link" value={url} onChange={() => undefined} readOnly />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          Done
        </Button>
        <Button
          data-autofocus
          onClick={() =>
            void navigator.clipboard
              ?.writeText(url)
              .then(() => setCopied(true))
              .catch(() => setCopied(false))
          }
        >
          {copied ? 'Copied' : 'Copy link'}
        </Button>
      </div>
    </Modal>
  );
}

function UsersTab() {
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [search, setSearch] = useState('');
  const [message, setMessage] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null);

  const load = useCallback(async () => {
    const q = search.trim() ? `?search=${encodeURIComponent(search.trim())}` : '';
    setUsers((await api.get<{ users: AdminUser[] }>(`/admin/users${q}`)).users);
  }, [search]);

  useEffect(() => {
    void Promise.resolve()
      .then(load)
      .catch((err: unknown) => setMessage({ tone: 'bad', text: errorMessage(err) }));
  }, [load]);

  const [dialog, setDialog] = useState<UserDialog | null>(null);
  const closeDialog = () => setDialog(null);
  const done = async (text: string) => {
    setMessage({ tone: 'ok', text });
    await load();
  };

  return (
    <div className="flex flex-col gap-4">
      <form
        className="flex gap-2"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          void load();
        }}
      >
        <label htmlFor="user-search" className="sr-only">
          Search by email
        </label>
        <input
          id="user-search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search by email"
          className="min-h-[42px] flex-1 rounded-[var(--radius-btn)] border border-line bg-card px-3"
        />
        <Button type="submit" variant="secondary">
          Search
        </Button>
      </form>
      {message && <Alert tone={message.tone}>{message.text}</Alert>}
      <Card className="overflow-x-auto">
        <table className="w-full text-[14px]">
          <thead className="bg-sunk text-left text-[12.5px] text-muted">
            <tr>
              <th className="px-3 py-2">Email</th>
              <th className="px-3 py-2">Status</th>
              <th className="px-3 py-2">Credits</th>
              <th className="px-3 py-2">Documents</th>
              <th className="px-3 py-2">Last sign-in</th>
              <th className="px-3 py-2">Actions</th>
            </tr>
          </thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id} className="border-t border-line" data-testid="admin-user-row">
                <td className="px-3 py-2">
                  {u.email} {u.role === 'admin' && <Pill>Admin</Pill>}
                </td>
                <td className="px-3 py-2">
                  <Pill tone={u.status === 'active' ? 'ok' : 'bad'}>{u.status}</Pill>
                </td>
                <td className="px-3 py-2">{u.credits.balance.toLocaleString('en-US')}</td>
                <td className="px-3 py-2">
                  {u.documents} · {formatBytes(u.storageBytes)}
                </td>
                <td className="px-3 py-2 text-muted">
                  {u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleDateString() : 'Never'}
                </td>
                <td className="px-3 py-2">
                  <div className="flex flex-wrap gap-1">
                    <Button
                      variant="secondary"
                      className="min-h-[32px] px-2 text-[12.5px]"
                      onClick={() => setDialog({ kind: 'credits', user: u })}
                    >
                      Credits
                    </Button>
                    {u.role === 'admin' ? (
                      // Admin accounts are protected; the API refuses these actions too.
                      <span className="self-center px-2 text-[12.5px] text-muted">
                        Protected admin
                      </span>
                    ) : (
                      <>
                        <Button
                          variant="ghost"
                          className="min-h-[32px] px-2 text-[12.5px]"
                          onClick={() => setDialog({ kind: 'status', user: u })}
                        >
                          {u.status === 'active' ? 'Suspend' : 'Restore'}
                        </Button>
                        <Button
                          variant="ghost"
                          className="min-h-[32px] px-2 text-[12.5px]"
                          onClick={() => setDialog({ kind: 'role', user: u })}
                        >
                          Make admin
                        </Button>
                        <Button
                          variant="ghost"
                          className="min-h-[32px] px-2 text-[12.5px]"
                          onClick={() => setDialog({ kind: 'reset', user: u })}
                        >
                          Reset link
                        </Button>
                      </>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>

      {dialog?.kind === 'credits' && (
        <CreditsDialog user={dialog.user} onClose={closeDialog} onDone={done} />
      )}
      {dialog?.kind === 'reset' && <ResetLinkDialog user={dialog.user} onClose={closeDialog} />}
      {dialog?.kind === 'status' &&
        (dialog.user.status === 'active' ? (
          <ConfirmDialog
            title="Suspend this account?"
            description={
              <>
                <strong className="text-ink">{dialog.user.email}</strong> is signed out on every
                device and cannot sign in until restored. Their documents are kept.
              </>
            }
            confirmLabel="Suspend account"
            onClose={closeDialog}
            onConfirm={async () => {
              await api.patch(`/admin/users/${dialog.user.id}`, { status: 'suspended' });
              await done(`${dialog.user.email} is suspended and signed out.`);
            }}
          />
        ) : (
          <ConfirmDialog
            title="Restore this account?"
            description={
              <>
                <strong className="text-ink">{dialog.user.email}</strong> can sign in again.
              </>
            }
            confirmLabel="Restore account"
            danger={false}
            onClose={closeDialog}
            onConfirm={async () => {
              await api.patch(`/admin/users/${dialog.user.id}`, { status: 'active' });
              await done(`${dialog.user.email} is active again.`);
            }}
          />
        ))}
      {dialog?.kind === 'role' && (
        <ConfirmDialog
          title="Make this user an admin?"
          description={
            <>
              <strong className="text-ink">{dialog.user.email}</strong> can manage users, credits
              and models. Admins never see document or chat content. Admin accounts cannot be
              suspended or demoted from this console.
            </>
          }
          confirmLabel="Make admin"
          danger
          onClose={closeDialog}
          onConfirm={async () => {
            await api.patch(`/admin/users/${dialog.user.id}`, { role: 'admin' });
            await done(`${dialog.user.email} is now an admin.`);
          }}
        />
      )}
    </div>
  );
}

function UsageTab() {
  const [usage, setUsage] = useState<Usage | null>(null);
  const [models, setModels] = useState<AdminModel[]>([]);
  const [days, setDays] = useState(30);
  useEffect(() => {
    void api.get<Usage>(`/admin/usage?days=${days}`).then(setUsage);
  }, [days]);
  useEffect(() => {
    void api.get<{ models: AdminModel[] }>('/admin/models').then((r) => setModels(r.models));
  }, []);
  // Provider fees for the real token counts, at the prices entered in Models.
  const feesOf = (row: Usage['byModel'][number]) => {
    const m = models.find((x) => x.id === row.model);
    return m ? providerCost(m, row.inputTokens, row.outputTokens) : null;
  };
  if (!usage) return <p className="text-muted">Loading…</p>;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-2">
        <label htmlFor="usage-days" className="text-[14px]">
          Period
        </label>
        <select
          id="usage-days"
          value={days}
          onChange={(e) => setDays(Number(e.target.value))}
          className="min-h-[36px] rounded-[var(--radius-btn)] border border-line bg-card px-2"
        >
          <option value={7}>Last 7 days</option>
          <option value={30}>Last 30 days</option>
          <option value={90}>Last 90 days</option>
        </select>
      </div>
      <div className="grid grid-cols-2 gap-3 min-[900px]:grid-cols-5">
        <Stat label="Users" value={usage.users.toLocaleString('en-US')} />
        <Stat label="Active" value={usage.activeUsers.toLocaleString('en-US')} />
        <Stat label="Documents" value={usage.documents.toLocaleString('en-US')} />
        <Stat label="Storage" value={formatBytes(usage.storageBytes)} />
        <Stat label="Answers" value={usage.answers.toLocaleString('en-US')} />
      </div>
      <Card className="overflow-x-auto">
        <table className="w-full text-[14px]">
          <thead className="bg-sunk text-left text-[12.5px] text-muted">
            <tr>
              <th className="px-3 py-2">Model</th>
              <th className="px-3 py-2">Calls</th>
              <th className="px-3 py-2">Input tokens</th>
              <th className="px-3 py-2">Output tokens</th>
              <th className="px-3 py-2">Credits used</th>
              <th className="px-3 py-2">Provider cost</th>
              <th className="px-3 py-2">Cost per credit</th>
            </tr>
          </thead>
          <tbody>
            {usage.byModel.length === 0 && (
              <tr>
                <td colSpan={7} className="px-3 py-4 text-muted">
                  No usage in this period.
                </td>
              </tr>
            )}
            {usage.byModel.map((m) => (
              <tr key={m.model} className="border-t border-line">
                <td className="px-3 py-2">{m.model}</td>
                <td className="px-3 py-2">{m.calls.toLocaleString('en-US')}</td>
                <td className="px-3 py-2">{m.inputTokens.toLocaleString('en-US')}</td>
                <td className="px-3 py-2">{m.outputTokens.toLocaleString('en-US')}</td>
                <td className="px-3 py-2">{m.credits.toLocaleString('en-US')}</td>
                <td className="px-3 py-2">
                  {feesOf(m) === null ? (
                    <span className="text-muted">Not set</span>
                  ) : (
                    formatUsd(feesOf(m) ?? 0)
                  )}
                </td>
                <td className="px-3 py-2">
                  {feesOf(m) === null || m.credits === 0 ? (
                    <span className="text-muted">–</span>
                  ) : (
                    formatUsd((feesOf(m) ?? 0) / m.credits)
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </div>
  );
}

/**
 * How a model's credit prices relate to tokens and to what the provider charges: what one
 * credit buys, what a typical question costs in credits and in provider fees, and so what
 * each credit costs you.
 */
function CreditMap({
  draft,
  saved,
}: {
  draft: Parameters<typeof costPerCredit>[0];
  saved: Parameters<typeof costPerCredit>[0];
}) {
  const buys = tokensPerCredit(draft);
  const credits = creditCost(draft);
  const before = creditCost(saved);
  const cost = providerCost(draft);
  const perCredit = costPerCredit(draft);
  const n = (v: number) => v.toLocaleString('en-US');
  const row = 'grid gap-0.5 min-[560px]:grid-cols-[150px_1fr] min-[560px]:gap-3';
  return (
    <section
      className="flex flex-col gap-2 rounded-[var(--radius-btn)] bg-sunk px-4 py-3 text-[13.5px]"
      aria-label="How credits match tokens"
      data-testid="credit-map"
    >
      <h3 className="text-[14px] font-semibold">How credits match tokens</h3>
      <div className={row}>
        <span className="text-muted">1 credit buys</span>
        <span>
          {buys.input === null ? 'unlimited' : `about ${n(buys.input)}`} tokens read, or{' '}
          {buys.output === null ? 'unlimited' : `about ${n(buys.output)}`} tokens written
        </span>
      </div>
      <div className={row}>
        <span className="text-muted">Typical question</span>
        <span>
          {n(TYPICAL.input)} tokens read + {n(TYPICAL.output)} written ={' '}
          <strong>
            {credits} credit{credits === 1 ? '' : 's'}
          </strong>
          {credits !== before && <> (now {before})</>}
        </span>
      </div>
      <div className={row}>
        <span className="text-muted">Provider cost</span>
        <span>
          {cost === null || perCredit === null ? (
            'Enter the provider\u2019s prices above to see what each credit costs you.'
          ) : (
            <>
              {formatUsd(cost)} for that question, so each credit costs you about{' '}
              <strong>{formatUsd(perCredit)}</strong>
            </>
          )}
        </span>
      </div>
      <p className="text-[12.5px] text-muted">
        Charges round up to whole credits, with at least 1 per answer. An answer&rsquo;s tokens
        include its chat title and any conversation summary. Changes apply to the next answer.
      </p>
    </section>
  );
}

/** Edit one model's name, prices and availability. */
function ModelDialog({
  model,
  onClose,
  onSaved,
}: {
  model: AdminModel;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [displayName, setDisplayName] = useState(model.displayName);
  const [input, setInput] = useState(String(model.creditsPer1kInput));
  const [output, setOutput] = useState(String(model.creditsPer1kOutput));
  const [multiplier, setMultiplier] = useState(String(model.multiplier));
  const [costIn, setCostIn] = useState(model.costPer1mInputUsd?.toString() ?? '');
  const [costOut, setCostOut] = useState(model.costPer1mOutputUsd?.toString() ?? '');
  const [enabled, setEnabled] = useState(model.enabled);
  const [isDefault, setIsDefault] = useState(model.isDefault);
  const ids = {
    name: useId(),
    input: useId(),
    output: useId(),
    mult: useId(),
    costIn: useId(),
    costOut: useId(),
  };

  const priceIn = Number(input);
  const priceOut = Number(output);
  const mult = Number(multiplier);
  const priceOk = (n: number, s: string) =>
    s.trim() !== '' && Number.isFinite(n) && n >= 0 && n <= 10_000;
  const multOk = multiplier.trim() !== '' && Number.isFinite(mult) && mult >= 0.01 && mult <= 100;
  // The provider's price is optional: blank means not entered yet.
  const usd = (s: string) => (s.trim() === '' ? null : Number(s));
  const usdIn = usd(costIn);
  const usdOut = usd(costOut);
  const usdOk = (n: number | null) => n === null || (Number.isFinite(n) && n >= 0 && n <= 10_000);
  const allOk =
    displayName.trim() !== '' &&
    priceOk(priceIn, input) &&
    priceOk(priceOut, output) &&
    multOk &&
    usdOk(usdIn) &&
    usdOk(usdOut);
  const draft = {
    creditsPer1kInput: priceIn,
    creditsPer1kOutput: priceOut,
    multiplier: mult,
    costPer1mInputUsd: usdIn,
    costPer1mOutputUsd: usdOut,
  };

  return (
    <FormDialog
      title={`Edit ${model.displayName}`}
      description={
        <>
          <span className="font-mono text-[13px]">{model.id}</span> · {model.provider}
        </>
      }
      submitLabel="Save model"
      wide
      onClose={onClose}
      onSubmit={async () => {
        if (!allOk) return 'Check the highlighted fields.';
        if (isDefault && !enabled) return 'The default model must stay enabled.';
        const patch: Record<string, unknown> = {};
        if (displayName.trim() !== model.displayName) patch.displayName = displayName.trim();
        if (priceIn !== model.creditsPer1kInput) patch.creditsPer1kInput = priceIn;
        if (priceOut !== model.creditsPer1kOutput) patch.creditsPer1kOutput = priceOut;
        if (mult !== model.multiplier) patch.multiplier = mult;
        if (usdIn !== model.costPer1mInputUsd) patch.costPer1mInputUsd = usdIn;
        if (usdOut !== model.costPer1mOutputUsd) patch.costPer1mOutputUsd = usdOut;
        if (enabled !== model.enabled) patch.enabled = enabled;
        if (isDefault && !model.isDefault) patch.isDefault = true;
        if (Object.keys(patch).length === 0) return;
        await api.patch(`/admin/models/${model.id}`, patch);
        await onSaved();
      }}
    >
      <TextInput
        id={ids.name}
        label="Name shown to users"
        value={displayName}
        onChange={setDisplayName}
        maxLength={60}
        invalid={displayName.trim() === ''}
        autoFocus
      />
      <div className="grid gap-4 min-[560px]:grid-cols-3">
        <TextInput
          id={ids.input}
          label="Input price"
          value={input}
          onChange={setInput}
          inputMode="decimal"
          invalid={!priceOk(priceIn, input)}
          hint="Credits per 1,000 tokens read"
        />
        <TextInput
          id={ids.output}
          label="Output price"
          value={output}
          onChange={setOutput}
          inputMode="decimal"
          invalid={!priceOk(priceOut, output)}
          hint="Credits per 1,000 tokens written"
        />
        <TextInput
          id={ids.mult}
          label="Multiplier"
          value={multiplier}
          onChange={setMultiplier}
          inputMode="decimal"
          invalid={!multOk}
          hint="0.01 to 100"
        />
      </div>
      <fieldset className="flex flex-col gap-2">
        <legend className="text-[14px] font-semibold">What the provider charges you</legend>
        <p className="text-[13px] text-muted">
          From {model.provider}&rsquo;s price list, in US dollars per 1 million tokens. Used only
          here, to show what a credit costs you. Leave blank if unknown.
        </p>
        <div className="grid gap-4 min-[560px]:grid-cols-2">
          <TextInput
            id={ids.costIn}
            label="Provider input price"
            value={costIn}
            onChange={setCostIn}
            inputMode="decimal"
            invalid={!usdOk(usdIn)}
            hint="US$ per 1M tokens read"
          />
          <TextInput
            id={ids.costOut}
            label="Provider output price"
            value={costOut}
            onChange={setCostOut}
            inputMode="decimal"
            invalid={!usdOk(usdOut)}
            hint="US$ per 1M tokens written"
          />
        </div>
      </fieldset>
      <div className="flex flex-wrap gap-5">
        <label className="flex items-center gap-2 text-[14px]">
          <input
            type="checkbox"
            checked={enabled}
            disabled={model.isDefault}
            onChange={(e) => {
              setEnabled(e.target.checked);
              if (!e.target.checked) setIsDefault(false);
            }}
          />
          Enabled
        </label>
        <label className="flex items-center gap-2 text-[14px]">
          <input
            type="checkbox"
            checked={isDefault}
            disabled={model.isDefault || !model.ready}
            onChange={(e) => {
              setIsDefault(e.target.checked);
              if (e.target.checked) setEnabled(true);
            }}
          />
          Used for all answers
        </label>
      </div>
      {!model.ready && (
        <Alert>
          The server has no API key for {model.provider}, so this model cannot answer. Add the key
          to the server settings first.
        </Alert>
      )}
      {model.isDefault && (
        <p className="text-[13px] text-muted">
          Every answer uses this model. To switch, edit another model and tick &ldquo;Used for all
          answers&rdquo;.
        </p>
      )}
      {allOk ? (
        <CreditMap draft={draft} saved={model} />
      ) : (
        <p className="rounded-[var(--radius-btn)] bg-sunk px-3 py-2 text-[13.5px]">
          Fill in valid prices to see how credits match tokens.
        </p>
      )}
    </FormDialog>
  );
}

function ModelsTab() {
  const [models, setModels] = useState<AdminModel[]>([]);
  const [offline, setOffline] = useState(false);
  const [editing, setEditing] = useState<AdminModel | null>(null);
  const [message, setMessage] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null);
  const load = useCallback(async () => {
    const data = await api.get<{ models: AdminModel[]; offline: boolean }>('/admin/models');
    setModels(data.models);
    setOffline(data.offline);
  }, []);
  useEffect(() => {
    void Promise.resolve()
      .then(() => load())
      .catch((err: unknown) => setMessage({ tone: 'bad', text: errorMessage(err) }));
  }, [load]);
  return (
    <div className="flex flex-col gap-3">
      <p className="text-[14px] text-muted">
        Users do not choose a model: every answer uses the one marked <strong>In use</strong>.
        Prices are in credits per 1,000 tokens, multiplied by the model multiplier. Enter each
        provider&rsquo;s own price to see what a credit costs you.
      </p>
      {offline && (
        <Alert tone="info">
          The server runs the offline demo AI (AI_PROVIDER=fake): answers are placeholders. Set
          AI_PROVIDER=openai and OPENAI_API_KEY to use real models.
        </Alert>
      )}
      {message && <Alert tone={message.tone}>{message.text}</Alert>}
      <Card className="overflow-x-auto">
        <table className="w-full text-[14px]">
          <thead className="bg-sunk text-left text-[12.5px] text-muted">
            <tr>
              <th className="px-3 py-2">Model</th>
              <th className="px-3 py-2">Input</th>
              <th className="px-3 py-2">Output</th>
              <th className="px-3 py-2">Multiplier</th>
              <th className="px-3 py-2">Typical question</th>
              <th className="px-3 py-2">Cost per credit</th>
              <th className="px-3 py-2">Status</th>
              <th className="px-3 py-2">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {models.map((m) => (
              <tr key={m.id} className="border-t border-line" data-testid="admin-model-row">
                <td className="px-3 py-2">
                  {m.displayName} <span className="text-[12px] text-muted">{m.provider}</span>
                </td>
                <td className="px-3 py-2">{m.creditsPer1kInput}</td>
                <td className="px-3 py-2">{m.creditsPer1kOutput}</td>
                <td className="px-3 py-2">×{m.multiplier}</td>
                <td className="px-3 py-2">{creditCost(m)} credits</td>
                <td className="px-3 py-2">
                  {costPerCredit(m) === null ? (
                    <span className="text-muted">Not set</span>
                  ) : (
                    formatUsd(costPerCredit(m) ?? 0)
                  )}
                </td>
                <td className="px-3 py-2">
                  <span className="flex flex-wrap gap-1">
                    <Pill tone={m.enabled ? 'ok' : 'bad'}>{m.enabled ? 'Enabled' : 'Off'}</Pill>
                    {m.isDefault && <Pill tone="gold">In use</Pill>}
                    {!m.ready && <Pill tone="bad">No API key</Pill>}
                  </span>
                </td>
                <td className="px-3 py-2 text-right">
                  <Button
                    variant="secondary"
                    className="min-h-[32px] px-3 text-[12.5px]"
                    aria-label={`Edit ${m.displayName}`}
                    onClick={() => setEditing(m)}
                  >
                    Edit
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      {editing && (
        <ModelDialog
          model={editing}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setMessage({ tone: 'ok', text: `${editing.displayName} saved.` });
            await load();
          }}
        />
      )}
    </div>
  );
}

function AuditTab() {
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  useEffect(() => {
    void api.get<{ entries: AuditEntry[] }>('/admin/audit').then((r) => setEntries(r.entries));
  }, []);
  return (
    <Card className="overflow-x-auto">
      <table className="w-full text-[14px]">
        <thead className="bg-sunk text-left text-[12.5px] text-muted">
          <tr>
            <th className="px-3 py-2">When</th>
            <th className="px-3 py-2">Action</th>
            <th className="px-3 py-2">By</th>
            <th className="px-3 py-2">Target</th>
          </tr>
        </thead>
        <tbody>
          {entries.map((e) => (
            <tr key={e.id} className="border-t border-line">
              <td className="px-3 py-2 whitespace-nowrap text-muted">
                {new Date(e.createdAt).toLocaleString()}
              </td>
              <td className="px-3 py-2 font-mono text-[13px]">{e.action}</td>
              <td className="px-3 py-2 font-mono text-[12px] text-muted">
                {e.actorId ?? 'system'}
              </td>
              <td className="px-3 py-2 font-mono text-[12px] text-muted">
                {e.targetType ? `${e.targetType} ${e.targetId ?? ''}` : ''}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

/** Accounts, credits, models, usage and audit. Never document or chat content. */
export default function AdminPage() {
  const { user } = useSession();
  const [tab, setTab] = useState<Tab>('Users');
  if (user?.role !== 'admin') return <Alert>Only administrators can open this page.</Alert>;
  return (
    <div className="flex flex-col gap-6">
      <div>
        <p className="label-caps text-gold-ink">Administration</p>
        <h1 className="mt-1">Admin console</h1>
        <p className="text-[14px] text-muted">
          Documents and chats are encrypted with each user&apos;s key and never shown here.
        </p>
      </div>
      <div role="tablist" aria-label="Admin sections" className="flex flex-wrap gap-1">
        {TABS.map((t) => (
          <button
            key={t}
            role="tab"
            type="button"
            aria-selected={tab === t}
            onClick={() => setTab(t)}
            className={`rounded-[var(--radius-btn)] px-3 py-1.5 text-[14px] font-semibold ${tab === t ? 'bg-navy text-white' : 'text-muted hover:bg-card'}`}
          >
            {t}
          </button>
        ))}
      </div>
      <div role="tabpanel">
        {tab === 'Users' && <UsersTab />}
        {tab === 'Usage' && <UsageTab />}
        {tab === 'Models' && <ModelsTab />}
        {tab === 'Audit log' && <AuditTab />}
      </div>
    </div>
  );
}
