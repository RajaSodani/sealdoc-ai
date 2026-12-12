import { MAX_UPLOAD_BYTES, SUPPORTED_FORMATS } from '@sealdoc/shared';
import { Card, Pill } from '@/components/ui';
import { formatBytes } from '@/lib/format';

export default function LibraryPage() {
  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="label-caps text-gold-ink">Private document vault</p>
          <h1 className="mt-1">Library</h1>
        </div>
        <Pill tone="ok">Encrypted</Pill>
      </header>

      <Card className="border-dashed p-10 text-center">
        <h2 className="text-[18px]">Your library is empty</h2>
        <p className="mx-auto mt-2 max-w-md text-muted">
          Uploading arrives with the library screen. Files up to {formatBytes(MAX_UPLOAD_BYTES)} in{' '}
          {SUPPORTED_FORMATS.map((f) => f.toUpperCase()).join(', ')} will be encrypted with your key
          before they are stored.
        </p>
      </Card>
    </div>
  );
}
