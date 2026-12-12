import { APP_NAME, MAX_UPLOAD_BYTES } from '@sealdoc/shared';
import { formatBytes } from '@/lib/format';

export default function HomePage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col justify-center gap-4 px-6">
      <p className="text-[11px] font-bold tracking-[0.2em] text-gold-ink uppercase">
        Private document vault
      </p>
      <h1 className="font-serif text-4xl font-semibold text-ink">{APP_NAME}</h1>
      <p className="text-muted">
        Upload documents up to {formatBytes(MAX_UPLOAD_BYTES)}, encrypted with a key unique to you,
        and ask questions about them. This is the part 1 scaffold; sign-in arrives in part 5.
      </p>
    </main>
  );
}
