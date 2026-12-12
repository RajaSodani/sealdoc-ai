import { Card } from '@/components/ui';

export default function ChatPage() {
  return (
    <div className="flex flex-col gap-6">
      <div>
        <p className="label-caps text-gold-ink">AI assistant</p>
        <h1 className="mt-1">Chat</h1>
      </div>
      <Card className="p-8 text-muted">
        Pick files or a folder and ask questions here once chat is built.
      </Card>
    </div>
  );
}
