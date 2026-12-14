# Security controls and launch check

Each control below says how it is checked. "Test" names the automated test that fails if
the control breaks; run them all with `pnpm test` and `pnpm --filter @sealdoc/web e2e`.
Status is as of the part 19 check (December 2026). Items marked **Open** need a decision
or work before launch.

## Data at rest

| Control                                                                                                                                                                    | How it is checked                                                                                                                            | Status   |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| Every document has its own key (AES-256-GCM), wrapped by the owner's key, wrapped by the master key in Secret Manager                                                      | `packages/crypto` tests; key-recovery drill                                                                                                  | Verified |
| Files, extracted text, versions, chunks, embeddings, titles, file names, folder and label names, chat messages, summaries and edit proposals are stored only as ciphertext | API and worker tests assert stored rows never contain the plaintext (`uploads.test.ts`, `ingest.test.ts`, `chat.test.ts`, `library.test.ts`) | Verified |
| Ciphertext is bound to its row and field (AAD), so it cannot be moved to another record                                                                                    | `packages/crypto` tests                                                                                                                      | Verified |
| Keyword search uses HMAC tokens, never plaintext words                                                                                                                     | `chunks.ts`, `retrieval.ts`; stored rows checked in `ingest.test.ts`                                                                         | Verified |
| A wrong or missing master key opens nothing                                                                                                                                | Drill with a random key fails at "user key" (run in part 19)                                                                                 | Verified |
| MongoDB connections use TLS in production                                                                                                                                  | Env check refuses non-TLS URIs (`env.test.ts`)                                                                                               | Verified |

## Access

| Control                                                                                                                                                            | How it is checked                                                                                          | Status   |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- | -------- |
| Every query on user data is scoped to the signed-in user by `forUser()`; unscoped access to user collections is refused                                            | `packages/db/src/scoped.test.ts`; cross-user tests in `uploads.test.ts`, `library.test.ts`, `chat.test.ts` | Verified |
| MongoDB rejects user-owned rows without a `userId` (server-side validator)                                                                                         | `packages/db/src/collections.test.ts`                                                                      | Verified |
| Chat never reads documents outside its scope, even when one is named with @                                                                                        | `chat.test.ts` "never uses a document outside the scope"                                                   | Verified |
| Answers can only cite passages the model was given; other citations are removed                                                                                    | `chat.test.ts` "drops citations"                                                                           | Verified |
| A cited passage opens only for its owner; its text is never put in a URL or browser storage                                                                        | `chat.test.ts` "answers with citations"                                                                    | Verified |
| Text a user selects to ask about is stored encrypted, sent to the model as marked data, only from documents in the chat, and erased with the document              | `chat.test.ts` "sends the selection as marked data"; `library.test.ts` purge                               | Verified |
| Answers and search use only the current version; an older version never answers, even while the new one is indexed                                                 | `chat.test.ts` "never answers from the older version"; `search.test.ts`                                    | Verified |
| Search matches text through the HMAC keyword index and decrypts only the best passage per document, for its owner; search words travel in a POST body, never a URL | `search.test.ts`                                                                                           | Verified |
| A newer file is re-encrypted under its document's own key; the old original and the upload's own copy are deleted                                                  | `ingest.test.ts` (worker) "becomes its next version"                                                       | Verified |
| No admin route returns document text, titles, file names, labels or chat content                                                                                   | `admin.test.ts` "no admin route returns document or chat content"                                          | Verified |
| Admins cannot change their own role or status; suspension signs the user out everywhere                                                                            | `admin.test.ts`                                                                                            | Verified |
| Password reset by admin is a one-time link, 30 minutes, token in the URL fragment                                                                                  | `auth.test.ts`                                                                                             | Verified |
| Sessions: httpOnly, Secure, SameSite=Strict cookies; refresh rotation with reuse detection; CSRF token on every state change; Origin check                         | `auth.test.ts`                                                                                             | Verified |
| Admin accounts cannot be suspended, demoted or sent a reset link from the console                                                                                  | `admin.test.ts` "lists users with totals"                                                                  | Verified |
| Brute force: per-IP limits on sign-up and sign-in, account lockout, optional Turnstile                                                                             | `auth.test.ts`                                                                                             | Verified |
| The worker accepts jobs only with a Google OIDC token from `sealdoc-tasks` (cloud) or the shared secret (local)                                                    | `jobs.test.ts`, `app.test.ts` (worker)                                                                     | Verified |

## Hostile files and prompts

| Control                                                                                                                                                                                               | How it is checked                                | Status                                             |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ | -------------------------------------------------- |
| 100 MB limit, checked at creation and on every part; SHA-256 per part and for the whole file                                                                                                          | `uploads.test.ts`                                | Verified                                           |
| File type checked by magic bytes, not only the extension; text must be valid UTF-8                                                                                                                    | `uploads.test.ts`                                | Verified                                           |
| Office files: zip bombs refused (entry count, total size, compression ratio); macro-enabled files refused                                                                                             | `ingest.test.ts`                                 | Verified                                           |
| Extraction and page rendering run in a worker thread with no environment variables, a memory cap and a time limit                                                                                     | `apps/worker/src/extract/sandbox.ts`             | Verified by review (no automated timeout test yet) |
| Document text is wrapped as data in the prompt and the model is told not to follow instructions in it                                                                                                 | `prompt.ts`                                      | Verified by review                                 |
| Hand edits: saved only against the version they started from (`If-Match`), so they never overwrite a newer change; must be valid UTF-8, non-empty and at most 5 MB; stored encrypted as a new version | `chat.test.ts` "editing by hand"                 | Verified                                           |
| The only tool the model has is `propose_edit`, which changes nothing until the user accepts; a proposal whose text is not in the document is dropped                                                  | `chat.test.ts`                                   | Verified                                           |
| Markdown from documents and models is rendered without raw HTML, and images are not loaded                                                                                                            | `markdown.tsx` (react-markdown, no `rehype-raw`) | Verified by review                                 |

## Browser and transport

| Control                                                                                                         | How it is checked                                   | Status   |
| --------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- | -------- |
| Web: nonce-based CSP, `strict-dynamic`, `connect-src` limited to the API, `frame-ancestors 'none'`, no referrer | `proxy.ts`; e2e tests fail on any CSP console error | Verified |
| API: `default-src 'none'` CSP, HSTS with preload, CORS only for the web origin(s)                               | `app.test.ts` (API)                                 | Verified |
| Production refuses http origins and worker URLs                                                                 | `env.test.ts`                                       | Verified |

## Money

| Control                                                                                                                                                                                                                               | How it is checked                                              | Status   |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | -------- |
| Credits are reserved before a model call, so parallel chats cannot overspend                                                                                                                                                          | `credits.test.ts` "parallel reservations never overspend"      | Verified |
| Each charge is recorded once (unique idempotency key); a retried settle records nothing                                                                                                                                               | `credits.test.ts`                                              | Verified |
| The ledger always sums to the balance                                                                                                                                                                                                 | `credits.test.ts`, `chat.test.ts`                              | Verified |
| Running out of credits gives a clear 402 and stores nothing                                                                                                                                                                           | `chat.test.ts`                                                 | Verified |
| Every new account starts with credits (`SIGNUP_CREDITS`, default 500; the app refuses to start with 0), recorded in the ledger                                                                                                        | `auth.test.ts`, `env.test.ts`                                  | Verified |
| Admin account from `ADMIN_EMAIL` / `ADMIN_PASSWORD`: created or updated on start (role, active status, password); a password change signs it out everywhere; the example password is refused in production; the email is never logged | `auth.test.ts` "admin account from ADMIN_EMAIL", `env.test.ts` | Verified |
| Chat titles come from the model, are cleaned (one line, 60 characters at most), stored encrypted, and charged with the answer; a failed title keeps the placeholder                                                                   | `chat.test.ts` "chat titles"                                   | Verified |
| AI provider errors keep only a short code (never the message, which can quote the key); users see a plain reason and are not charged                                                                                                  | `ai.test.ts`, `chat.test.ts` "when the AI provider fails"      | Verified |

## Deletion

| Control                                                                                                              | How it is checked                                                                             | Status   |
| -------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | -------- |
| Deleted documents disappear at once from lists, chat scopes and reads                                                | `library.test.ts`                                                                             | Verified |
| After `PURGE_AFTER_DAYS` the nightly purge removes chunks, versions, files and the document row with its wrapped key | `library.test.ts` "purges every trace"                                                        | Verified |
| Abandoned uploads are removed after 24 hours                                                                         | `packages/storage/src/cleanup.ts`; TTL index checked in `packages/db/src/collections.test.ts` | Verified |

## Supply chain and operations

| Control                                                                                                                             | How it is checked                                                    | Status                              |
| ----------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- | ----------------------------------- |
| `pnpm audit`: no known vulnerabilities (exceljs and pptxgenjs sub-dependencies pinned to patched versions in `pnpm-workspace.yaml`) | `pnpm audit`                                                         | Verified                            |
| Logs carry ids, counts and error types only; never content, names, tokens or keys                                                   | `packages/shared/src/log.test.ts`                                    | Verified                            |
| Secrets live in Secret Manager, never in the image or repository; `.dockerignore` excludes `.env`                                   | Deploy doc; `.dockerignore`                                          | Verified                            |
| 100 MB load test passes within the worker's memory                                                                                  | `scripts/load-test.mjs`; results in `docs/operations.md`             | Verified locally                    |
| Backup restore and key-recovery drill                                                                                               | `pnpm --filter @sealdoc/worker drill`; steps in `docs/operations.md` | Verified locally; repeat on staging |

## Open before launch

- **Credit prices are placeholders.** Set real prices and multipliers in Admin, Models.
- **Gemini is not built.** The provider layer has OpenAI and Anthropic only.
- **Real-model checks.** All tests use the offline provider. Run the chat and OCR flows once
  on staging with real keys, and check answer quality and citation pages by hand.
- **Atlas backups.** Turn on continuous backup in Atlas and run the drill on a restored
  copy (see `docs/operations.md`).
- **Email verification and MFA** are phase 2.
- **Penetration test.** An outside review before real customer data is recommended.
- **Embedding model changes** need every document re-indexed (vectors of different
  models cannot be compared). There is no bulk re-index command yet.
