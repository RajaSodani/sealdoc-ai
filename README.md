# SealdocAI

A private document vault with an AI assistant. Users upload documents (PDF, DOCX, XLSX, PPTX, TXT, MD, CSV, up to 100 MB), every file and its extracted text is encrypted with a key unique to that user, and a chatbot answers questions about one file, several files or a folder, with page citations.

## Repository layout

```
apps/
  web/       Next.js + Tailwind frontend (Firebase App Hosting)
  api/       Express REST + SSE API (Cloud Run)
  worker/    Background jobs: extraction, OCR, embeddings, purge (Cloud Run + Cloud Tasks)
packages/
  shared/    Constants, environment validation, the redacting logger, shared types
  db/        MongoDB connection, collection types, indexes and the user-scoped data layer
  crypto/    Envelope encryption: master key, user keys, document keys, fields, segments, blind index
  storage/   Encrypted files in GridFS (one encrypted segment per chunk), versions, upload cleanup
  jobs/      Job queues (Cloud Tasks, local HTTP, in-memory) and worker authentication
  ingest/    Text extraction to Markdown with page markers, PDF page rendering for OCR, chunking
  ai/        AI providers (OpenAI, Anthropic, and an offline fake for tests): chat, embeddings, OCR
  config/    Shared tsconfig and ESLint settings
docs/
  deploy-staging.md   One-time Google Cloud setup and how staging deploys
  security.md         Security controls and how each one is checked
  operations.md       Backups, key-recovery drill, nightly purge, load test results
scripts/
  load-test.mjs       Concurrent large uploads against a running stack
```

## Requirements

- Node.js 22 (see `.nvmrc`)
- pnpm 10 (`corepack enable` picks the version pinned in `package.json`)
- Docker, for the local MongoDB

## First run

```bash
cp .env.example .env
pnpm install
pnpm db:up
pnpm dev
```

## Commands

| Command                                            | What it does                                                                               |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `pnpm install`                                     | Install all dependencies                                                                   |
| `pnpm db:up`                                       | Start local MongoDB (Docker, one-node replica set)                                         |
| `pnpm db:down`                                     | Stop local MongoDB (data stays in a Docker volume)                                         |
| `pnpm dev`                                         | Start web (port 3000), API (4000) and worker (4100) together                               |
| `pnpm lint`                                        | ESLint in every package                                                                    |
| `pnpm typecheck`                                   | TypeScript checks in every package                                                         |
| `pnpm test`                                        | Vitest in every package                                                                    |
| `pnpm build`                                       | Production build of every app                                                              |
| `pnpm format`                                      | Format the repo with Prettier                                                              |
| `pnpm --filter @sealdoc/web e2e`                   | Playwright tests against a running stack (`E2E_BASE_URL`, default `http://localhost:3000`) |
| `pnpm --filter @sealdoc/api admin:promote <email>` | Give an existing account the admin role (`--demote` takes it away)                         |
| `pnpm --filter @sealdoc/worker drill [n]`          | Key-recovery drill: open `n` sampled documents with the current master key                 |
| `node scripts/load-test.mjs --users 3 --mb 100`    | Upload large files from several users at once and time processing                          |

Once `pnpm dev` is running, `/health` on ports 4000 and 4100 says the process is up and `/ready` says it can reach MongoDB.

Tests need no running database: `packages/db` starts an in-memory MongoDB replica set (downloaded once, then cached). Sample PDF, DOCX, XLSX and PPTX files are generated during the tests, so the repo holds no binary fixtures.

## How a document flows

1. **Upload** (`POST /uploads`, `PUT /uploads/:id/parts/:n`, `POST /uploads/:id/complete`). The browser sends 8 MB parts, each with its SHA-256. The API checks the first bytes against the claimed format, encrypts each 1 MB segment with the document's own key and writes it straight into GridFS. Completing checks the SHA-256 of the whole file. Uploads not finished in 24 hours are removed.
2. **Queue**. The API queues an `ingest` job holding ids only. Locally it posts to the worker with a shared secret; in the cloud it is a Cloud Task signed with OIDC.
3. **Extract**. The worker decrypts the file and extracts its text in a worker thread with a time and memory limit and no access to the process's environment. Office files are checked for macros, zip bombs and type mismatches first.
4. **OCR**. PDF pages with no text are rendered to images in the same sandbox and read by the OCR model (at most `OCR_MAX_PAGES` per document).
5. **Version 1**. The Markdown text, with `<!-- page: N -->` markers, is stored encrypted with the document key. The web app follows progress on `GET /documents/:id/events` (server-sent events) and reads the text from `GET /documents/:id/content`.
6. **Chunks and embeddings**. The text is split into overlapping passages, embedded in batches and stored encrypted (text, section path and vector), with HMAC keyword tokens for search.
7. **Chat**. A conversation covers one document, several, or a folder. Each question finds the best passages (vector similarity plus keyword tokens, decrypted in memory), sends them to the model as data, and streams the answer with page citations. Credits are reserved first and charged once for the tokens used.
8. **Edits**. The model can propose exact text changes, shown as a redline. Users can also edit the text themselves (Edit on the document page, up to 5 MB of text) and review their changes as a redline before saving. Either way a new version is saved and re-indexed; older versions can be viewed and restored.
9. **Delete and purge**. Deleting hides a document at once; after `PURGE_AFTER_DAYS` the nightly purge removes every trace, its key included.

Failed jobs retry up to 3 times; files that can never be read (password-protected, macros, damaged) fail at once with a reason code, and `POST /documents/:id/retry` queues them again.

## AI settings

`AI_PROVIDER=fake` (the default) runs everything offline with a simple built-in model, which is what the tests use. Set `AI_PROVIDER=openai` and `OPENAI_API_KEY` for real answers, embeddings and OCR; add `ANTHROPIC_API_KEY` to offer Claude models. Which models users can pick, and their credit prices, are set in Admin, Models. Changing `OPENAI_EMBEDDING_MODEL` or its dimensions means every document must be re-indexed.

## Encryption

A master key (Secret Manager in the cloud, `MASTER_KEY` locally) wraps one key per user, which wraps one key per document. Everything a user writes or uploads is encrypted with AES-256-GCM, with the record and field bound into each ciphertext so values cannot be moved between records. The database holds no file names, titles or document text in plain form. Logs hold ids, counts and error types only.

## Deploying

`docs/deploy-staging.md` walks through the one-time Google Cloud setup. After that, every push to `main` deploys the API and worker to Cloud Run (`.github/workflows/deploy-staging.yml`), and Firebase App Hosting deploys the web app. Both server images build from the root `Dockerfile` (`--build-arg APP=api` or `APP=worker`).

## Data access rule

Route handlers read and write user data only through `forUser(db, userId)` from `@sealdoc/db`, with `userId` taken from the verified session, never from the request. Every query is limited to that user's rows, inserts are stamped with the owner, and the owner can never be changed. MongoDB also rejects any row in a user-owned collection that has no `userId`.

## Development parts

Phase 1 is delivered in 19 reviewable parts:

1. Repo scaffold
2. Config and data layer
3. Encryption
4. Auth API (sign-up, sign-in, refresh rotation, lockout, admin reset links)
5. Web shell and theme (sign-in pages, app shell, nonce CSP)
6. Staging deploy config (Dockerfile, Cloud Run workflow, App Hosting, structured logs)
7. Upload API
8. Worker and job queue
9. Text extraction
10. AI provider layer and OCR
11. Chunks and embeddings
12. Library UI (folders, labels, upload, document view)
13. Delete and purge
14. Credits and model catalogue
15. Chat backend (retrieval, citations, streaming, summaries)
16. Chat UI
17. Edit proposals and versions
18. Admin console
19. Hardening and launch check (`docs/security.md`, `docs/operations.md`)
