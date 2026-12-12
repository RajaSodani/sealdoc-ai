/**
 * Runs inside a worker thread with its own memory limit and no environment variables:
 * a hostile file can at worst exhaust this thread, never read the process's secrets.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { ExtractionError, extract, type ExtractFormat } from '@sealdoc/ingest';

const { format, bytes } = workerData as { format: ExtractFormat; bytes: Uint8Array };

extract(format, bytes).then(
  (result) => parentPort?.postMessage({ ok: true, result }),
  (err: unknown) =>
    parentPort?.postMessage({ ok: false, code: err instanceof ExtractionError ? err.code : null }),
);
