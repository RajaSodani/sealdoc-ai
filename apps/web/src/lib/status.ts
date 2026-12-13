import type { DocumentView } from './types';

const STAGES: Record<string, string> = {
  extract: 'Reading text',
  ocr: 'Reading scanned pages',
  chunk: 'Organising',
  embed: 'Indexing',
};

const ERRORS: Record<string, string> = {
  macros_not_allowed: 'Files with macros are not accepted.',
  password_protected: 'This file is password protected. Remove the password and upload it again.',
  damaged_file: 'This file looks damaged and could not be read.',
  no_text_found: 'No text could be found in this file.',
  extraction_timeout: 'This file took too long to read.',
  too_large_to_extract: 'This file is too complex to read.',
  queue_unavailable: 'Processing could not start. Try again.',
  replaced_document_missing: 'The document this file was meant to update has been deleted.',
};

/** Plain words for where a document is in processing. */
export function statusText(doc: Pick<DocumentView, 'status' | 'processing'>): string {
  switch (doc.status) {
    case 'uploading':
      return 'Uploading';
    case 'queued':
      return 'Waiting to process';
    case 'processing':
      return `${STAGES[doc.processing.stage ?? 'extract'] ?? 'Processing'} ${doc.processing.progress}%`;
    case 'ready':
      return 'Ready';
    case 'failed':
      return ERRORS[doc.processing.error ?? ''] ?? 'Processing failed.';
  }
}
