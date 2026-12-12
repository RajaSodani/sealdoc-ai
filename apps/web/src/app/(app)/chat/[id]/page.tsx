'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { ChatPanel } from '@/components/chat-panel';
import { useState } from 'react';
import { ConfirmDialog } from '@/components/dialog';
import { Button } from '@/components/ui';
import { api } from '@/lib/api';
import { useLibrary } from '@/lib/library';

export default function ConversationPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { conversations, refreshChats } = useLibrary();
  const title = conversations.find((c) => c.id === id)?.title ?? 'Chat';
  const [confirming, setConfirming] = useState(false);
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <Link href="/chat" className="label-caps text-gold-ink hover:underline">
            ← All chats
          </Link>
          <h1 className="mt-1 truncate text-[26px]">{title}</h1>
        </div>
        <Button variant="ghost" className="text-[13px]" onClick={() => setConfirming(true)}>
          Delete chat
        </Button>
      </div>
      {confirming && (
        <ConfirmDialog
          title="Delete this chat?"
          description="All its messages and suggested edits are removed. Your documents are not changed."
          confirmLabel="Delete chat"
          onClose={() => setConfirming(false)}
          onConfirm={async () => {
            await api.delete(`/conversations/${id}`);
            await refreshChats();
            router.push('/chat');
          }}
        />
      )}
      <ChatPanel conversationId={id} />
    </div>
  );
}
