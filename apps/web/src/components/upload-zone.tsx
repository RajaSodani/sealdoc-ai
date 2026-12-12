'use client';

import { MAX_UPLOAD_BYTES, SUPPORTED_FORMATS } from '@sealdoc/shared';
import { useRef, useState, type DragEvent } from 'react';
import { API_URL, errorMessage } from '@/lib/api';
import { formatBytes } from '@/lib/format';
import { statusText } from '@/lib/status';
import type { DocumentView } from '@/lib/types';
import { uploadFile } from '@/lib/upload';
import { Card } from './ui';

interface Item {
  key: string;
  name: string;
  /** Upload percent, then processing status from the API. */
  percent: number;
  status: string;
  error: string | null;
  done: boolean;
}

const ACCEPT = SUPPORTED_FORMATS.map((f) => `.${f}`).join(',');

/** Drop zone with live progress: bytes sent, then processing stages over server-sent events. */
export function UploadZone({
  folderId,
  onChange,
}: {
  folderId: string | null;
  onChange: () => void;
}) {
  const [items, setItems] = useState<Item[]>([]);
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const update = (key: string, patch: Partial<Item>) =>
    setItems((list) => list.map((i) => (i.key === key ? { ...i, ...patch } : i)));

  const watch = (key: string, id: string) => {
    const events = new EventSource(`${API_URL}/documents/${id}/events`, { withCredentials: true });
    events.addEventListener('status', (e) => {
      const doc = JSON.parse((e as MessageEvent<string>).data) as Pick<
        DocumentView,
        'status' | 'processing'
      >;
      const finished = doc.status === 'ready' || doc.status === 'failed';
      update(key, {
        status: statusText(doc),
        percent: doc.status === 'processing' ? doc.processing.progress : 100,
        error: doc.status === 'failed' ? statusText(doc) : null,
        done: finished,
      });
      if (finished) {
        events.close();
        onChange();
        // A finished upload now has its row in the library below; failures stay listed.
        if (doc.status === 'ready') {
          setTimeout(() => setItems((list) => list.filter((i) => i.key !== key)), 4000);
        }
      }
    });
    events.onerror = () => {
      // The browser reconnects by itself; the stream also ends when processing ends.
    };
  };

  const start = (files: FileList | File[]) => {
    for (const file of Array.from(files)) {
      const key = `${file.name}-${file.size}-${Math.random()}`;
      const tooBig = file.size > MAX_UPLOAD_BYTES;
      setItems((list) => [
        {
          key,
          name: file.name,
          percent: 0,
          status: tooBig ? '' : 'Encrypting and uploading',
          error: tooBig ? 'Over the 100 MB limit.' : null,
          done: tooBig,
        },
        ...list,
      ]);
      if (tooBig) continue;
      uploadFile(file, folderId, (p) =>
        update(key, { percent: p.percent, status: `Uploading ${p.percent}%` }),
      ).then(
        (id) => {
          update(key, { status: 'Waiting to process', percent: 0 });
          onChange();
          watch(key, id);
        },
        (err: unknown) => update(key, { error: errorMessage(err), done: true }),
      );
    }
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    if (e.dataTransfer.files.length) start(e.dataTransfer.files);
  };

  return (
    <div className="flex flex-col gap-3">
      <Card className={`border-dashed transition-colors ${over ? 'border-gold bg-gold/5' : ''}`}>
        <div
          className="flex flex-col items-center gap-2 p-8 text-center"
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={onDrop}
          data-testid="drop-zone"
        >
          <p className="font-serif text-[18px] font-semibold">Drop files here</p>
          <p className="text-[14px] text-muted">
            Up to {formatBytes(MAX_UPLOAD_BYTES)} each:{' '}
            {SUPPORTED_FORMATS.map((f) => f.toUpperCase()).join(', ')}. Encrypted with your key
            before storage.
          </p>
          <button
            type="button"
            className="mt-1 rounded-[var(--radius-btn)] bg-navy px-4 py-2 text-[14.5px] font-semibold text-white hover:bg-navy-dark"
            onClick={() => input.current?.click()}
          >
            Choose files
          </button>
          <input
            ref={input}
            type="file"
            multiple
            accept={ACCEPT}
            className="sr-only"
            aria-label="Choose files to upload"
            onChange={(e) => {
              if (e.target.files) start(e.target.files);
              e.target.value = '';
            }}
          />
        </div>
      </Card>
      {items.length > 0 && (
        <ul className="flex flex-col gap-2" aria-label="Uploads">
          {items.map((i) => (
            <li
              key={i.key}
              className="rounded-[var(--radius-btn)] border border-line bg-card px-3 py-2"
              data-testid="upload-item"
            >
              <div className="flex items-center justify-between gap-3 text-[14px]">
                <span className="truncate font-semibold">{i.name}</span>
                <span className="flex items-center gap-2">
                  <span className={i.error ? 'text-bad' : 'text-muted'} data-testid="upload-status">
                    {i.error ?? i.status}
                  </span>
                  {i.error && (
                    <button
                      type="button"
                      aria-label={`Dismiss ${i.name}`}
                      onClick={() => setItems((list) => list.filter((x) => x.key !== i.key))}
                      className="grid size-6 place-items-center rounded text-muted hover:bg-sunk hover:text-ink"
                    >
                      ×
                    </button>
                  )}
                </span>
              </div>
              {!i.done && (
                <div
                  className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-sunk"
                  role="progressbar"
                  aria-valuenow={i.percent}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-label={`${i.name} progress`}
                >
                  <div
                    className="h-full bg-navy transition-[width]"
                    style={{ width: `${i.percent}%` }}
                  />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
