import { api } from './api';

export interface UploadProgress {
  /** 0 to 100 while bytes are sent. */
  percent: number;
  documentId: string | null;
}

async function sha256Hex(data: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Sends a file in 8 MB parts, each with its SHA-256, then asks the API to finish it.
 * The whole-file hash is built from the parts as they go, so the file is read once.
 */
export async function uploadFile(
  file: File,
  folderId: string | null,
  onProgress: (p: UploadProgress) => void,
  signal?: AbortSignal,
  /** Upload a newer file for this document: it becomes the document's next version. */
  replacesId?: string,
): Promise<string> {
  const created = await api.post<{ uploadId: string; partBytes: number; partCount: number }>(
    '/uploads',
    {
      fileName: file.name,
      sizeBytes: file.size,
      ...(replacesId ? { replacesId } : folderId ? { folderId } : {}),
    },
  );
  const id = created.uploadId;
  onProgress({ percent: 0, documentId: id });
  // Hash the whole file for the completion check. WebCrypto has no streaming digest, so
  // read the file once here; at most 100 MB.
  const whole = await sha256Hex(await file.arrayBuffer());
  try {
    for (let n = 0; n < created.partCount; n++) {
      const part = await file
        .slice(n * created.partBytes, (n + 1) * created.partBytes)
        .arrayBuffer();
      await api.raw('PUT', `/uploads/${id}/parts/${n}`, {
        body: part,
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-Part-SHA256': await sha256Hex(part),
        },
        ...(signal ? { signal } : {}),
      });
      onProgress({ percent: Math.round(((n + 1) / created.partCount) * 100), documentId: id });
    }
    await api.post(`/uploads/${id}/complete`, { sha256: whole });
  } catch (err) {
    await api.delete(`/uploads/${id}`).catch(() => undefined);
    throw err;
  }
  return id;
}
