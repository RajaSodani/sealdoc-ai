/** Product name shown in the UI and logs. */
export const APP_NAME = 'SealdocAI';

/** Largest file a user can upload: 100 MB. */
export const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;

/** Size of each upload part sent by the browser: 8 MB. */
export const UPLOAD_PART_BYTES = 8 * 1024 * 1024;

/** Size of each encrypted segment written to storage: 1 MB. */
export const ENCRYPTION_SEGMENT_BYTES = 1024 * 1024;

/** Most documents one chat can cover, whether chosen one by one or through a folder. */
export const CHAT_SCOPE_MAX_DOCUMENTS = 25;

/** Largest document text (UTF-8 bytes) that can be edited by hand in the browser. */
export const MAX_EDIT_BYTES = 5 * 1024 * 1024;

/** Days a soft-deleted document is kept before it is purged. */
export const PURGE_AFTER_DAYS = 30;

/** Model used for every request unless the user picks another. */
export const DEFAULT_MODEL = 'gpt-6-luna';

/** File formats accepted in phase 1. */
export const SUPPORTED_FORMATS = ['pdf', 'docx', 'xlsx', 'pptx', 'txt', 'md', 'csv'] as const;
export type SupportedFormat = (typeof SUPPORTED_FORMATS)[number];

/**
 * The master key in .env.example, for local development only.
 * The API and worker refuse to start in production with it.
 */
export const EXAMPLE_MASTER_KEY = 'ZGV2LW9ubHktbWFzdGVyLWtleS1kby1ub3QtdXNlISE=';

/** The admin password in .env.example. Production refuses to start with it. */
export const EXAMPLE_ADMIN_PASSWORD = 'change-me-local-admin-password';

/** Most characters of selected document text a chat question can quote. */
export const MAX_QUOTE_CHARS = 4000;
