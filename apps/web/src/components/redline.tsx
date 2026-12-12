'use client';

import { useState } from 'react';
import { api, errorMessage } from '@/lib/api';
import { diffWords } from '@/lib/diff';
import { stripMarkers } from '@/lib/pages';
import type { Proposal } from '@/lib/types';
import { Alert, Button, Pill } from './ui';

const STATUS: Record<Proposal['status'], { text: string; tone: 'gold' | 'ok' | 'bad' | 'navy' }> = {
  pending: { text: 'Suggested edit', tone: 'gold' },
  accepted: { text: 'Accepted', tone: 'ok' },
  rejected: { text: 'Rejected', tone: 'navy' },
  stale: { text: 'Out of date', tone: 'bad' },
};

/** A proposed edit as a redline: removed words struck through, added words underlined. */
export function RedlineCard({
  proposal,
  conversationId,
  messageId,
  documentTitle,
  onDecided,
}: {
  proposal: Proposal;
  conversationId: string;
  messageId: string;
  documentTitle: string;
  onDecided: () => void;
}) {
  const [busy, setBusy] = useState<'accept' | 'reject' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const decide = async (action: 'accept' | 'reject') => {
    setBusy(action);
    try {
      await api.post(`/conversations/${conversationId}/messages/${messageId}/proposal/${action}`);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
      onDecided();
    }
  };
  const s = STATUS[proposal.status];
  return (
    <div
      className="mt-3 rounded-[var(--radius-btn)] border border-gold/40 bg-card p-3"
      data-testid="redline-card"
    >
      <div className="flex items-center justify-between gap-2">
        <p className="text-[13px] font-semibold">Edit to {documentTitle}</p>
        <Pill tone={s.tone}>{s.text}</Pill>
      </div>
      <div className="mt-2 flex flex-col gap-2">
        {proposal.changes.map((c, i) => (
          <p
            key={i}
            className="rounded bg-sunk p-2 text-[14px] leading-relaxed whitespace-pre-wrap"
          >
            {diffWords(stripMarkers(c.before), stripMarkers(c.after)).map((p, j) =>
              p.kind === 'same' ? (
                <span key={j}>{p.text}</span>
              ) : p.kind === 'removed' ? (
                <del key={j} className="bg-bad/10 text-bad">
                  {p.text}
                </del>
              ) : (
                <ins key={j} className="bg-ok/10 text-ok">
                  {p.text}
                </ins>
              ),
            )}
          </p>
        ))}
      </div>
      {proposal.status === 'stale' && (
        <p className="mt-2 text-[13px] text-muted">
          The document changed after this was suggested. Ask again to get an edit for the current
          text.
        </p>
      )}
      {proposal.status === 'pending' && (
        <div className="mt-3 flex gap-2">
          <Button
            className="min-h-[34px] px-3 text-[13px]"
            busy={busy === 'accept'}
            onClick={() => void decide('accept')}
          >
            Accept
          </Button>
          <Button
            variant="secondary"
            className="min-h-[34px] px-3 text-[13px]"
            busy={busy === 'reject'}
            onClick={() => void decide('reject')}
          >
            Reject
          </Button>
        </div>
      )}
      {error && (
        <div className="mt-2">
          <Alert>{error}</Alert>
        </div>
      )}
    </div>
  );
}
