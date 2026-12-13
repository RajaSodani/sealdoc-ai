'use client';

import { SUPPORTED_FORMATS } from '@sealdoc/shared';
import { useEffect, useRef, useState } from 'react';
import { api, API_URL, errorMessage } from '@/lib/api';
import { statusText } from '@/lib/status';
import type { DocumentView } from '@/lib/types';
import { uploadFile } from '@/lib/upload';
import { Button } from './ui';

const ACCEPT = SUPPORTED_FORMATS.map((f) => `.${f}`).join(',');

/**
 * Uploads a newer file for a document. The server reads it, then makes it the document's
 * next version: answers use only the new text, and earlier versions stay in Versions.
 */
export function NewVersionButton({
  documentId,
  currentVersionId,
  disabled,
  onDone,
  onError,
}: {
  documentId: string;
  currentVersionId: string | null;
  disabled: boolean;
  onDone: () => void;
  onError: (message: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const events = useRef<EventSource | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => () => events.current?.close(), []);

  const finish = (error: string | null) => {
    events.current?.close();
    events.current = null;
    setStatus(null);
    if (error) onError(error);
    else onDone();
  };

  const start = async (file: File) => {
    const before = currentVersionId;
    setStatus('Uploading 0%');
    let uploadId: string;
    try {
      uploadId = await uploadFile(
        file,
        null,
        (p) => setStatus(`Uploading ${p.percent}%`),
        undefined,
        documentId,
      );
    } catch (err) {
      finish(errorMessage(err));
      return;
    }
    setStatus('Waiting to process');
    const source = new EventSource(`${API_URL}/documents/${uploadId}/events`, {
      withCredentials: true,
    });
    events.current = source;
    source.addEventListener('status', (e) => {
      const doc = JSON.parse((e as MessageEvent<string>).data) as Pick<
        DocumentView,
        'status' | 'processing'
      >;
      if (doc.status === 'ready') finish(null);
      else if (doc.status === 'failed') {
        finish(statusText(doc));
        // Nothing of a failed newer file should be kept.
        void api.delete(`/documents/${uploadId}`).catch(() => undefined);
      } else setStatus(`New version: ${statusText(doc)}`);
    });
    // The upload row is removed once merged, so a reconnect can find nothing: check
    // whether the document has moved on to a new version instead.
    source.onerror = () => {
      void api
        .get<{ document: DocumentView }>(`/documents/${documentId}`)
        .then((r) => {
          if (events.current === source && r.document.currentVersionId !== before) finish(null);
        })
        .catch(() => undefined);
    };
  };

  return (
    <>
      <Button
        variant="secondary"
        disabled={disabled || status !== null}
        busy={status !== null}
        onClick={() => input.current?.click()}
        title="Upload a newer file of this document. Answers will use only the new version."
      >
        {status ?? 'Upload new version'}
      </Button>
      <input
        ref={input}
        type="file"
        accept={ACCEPT}
        className="sr-only"
        aria-label="Choose a newer file for this document"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) void start(file);
        }}
      />
    </>
  );
}
