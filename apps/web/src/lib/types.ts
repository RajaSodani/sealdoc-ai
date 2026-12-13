export type DocStatus = 'uploading' | 'queued' | 'processing' | 'ready' | 'failed';

export interface DocumentView {
  id: string;
  title: string;
  fileName: string;
  format: 'pdf' | 'docx' | 'xlsx' | 'pptx' | 'txt' | 'md' | 'csv';
  sizeBytes: number;
  pageCount: number | null;
  status: DocStatus;
  processing: {
    stage: 'extract' | 'ocr' | 'chunk' | 'embed' | null;
    progress: number;
    error: string | null;
  };
  folderId: string | null;
  labelIds: string[];
  currentVersionId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Folder {
  id: string;
  parentId: string | null;
  name: string;
}

export interface Label {
  id: string;
  name: string;
  color: string;
}

export interface Model {
  id: string;
  provider: string;
  displayName: string;
  creditsPer1kInput: number;
  creditsPer1kOutput: number;
  multiplier: number;
  isDefault: boolean;
}

export interface Citation {
  documentId: string;
  versionId: string;
  chunkId: string;
  page: number | null;
}

export interface Change {
  before: string;
  after: string;
}

export interface Proposal {
  targetDocumentId: string;
  baseVersionId: string;
  status: 'pending' | 'accepted' | 'rejected' | 'stale';
  changes: Change[];
  resultVersionId: string | null;
}

export interface Quote {
  documentId: string;
  text: string;
}

export interface Message {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  citations: Citation[];
  mentionedDocumentIds: string[];
  /** Questions only: the document text the user selected to ask about. */
  quote: Quote | null;
  proposal: Proposal | null;
  model: string | null;
  regeneratedFromId: string | null;
  variant: number;
  creditsCharged: number;
  status: 'streaming' | 'complete' | 'failed';
  createdAt: string;
}

export interface Conversation {
  id: string;
  title: string | null;
  scope: {
    kind: 'documents' | 'folder';
    documentIds: string[];
    folderId: string | null;
    includeSubfolders: boolean;
  };
  origin: 'chat_page' | 'document_panel';
  messageCount: number;
  lastMessageAt: string | null;
  createdAt: string;
}

export interface Version {
  id: string;
  versionNo: number;
  source: 'extraction' | 'proposal' | 'manual' | 'edit' | 'upload';
  sizeBytes: number;
  current: boolean;
  createdAt: string;
}
