<div align="center">

# SealdocAI

**A private document vault with an AI assistant.**
Upload contracts, policies and reports, ask questions with page-level citations, and edit them with AI suggestions you approve. Every file is encrypted with a key unique to its owner.

### Try it live: [sealdoc-ai.rajasodani.com](https://sealdoc-ai.rajasodani.com)

[Features](#features) · [Demo video](#demo) · [Quick start](#quick-start) · [How it works](#how-it-works) · [Security](#security) · [Configuration](#configuration) · [Setup guide](docs/setup.md)

<br />

<a id="demo"></a>

[![Watch the 2-minute demo](docs/demo/sealdoc-demo-poster.jpg)](docs/demo/sealdoc-demo.mp4)

**[Watch the 2-minute demo](docs/demo/sealdoc-demo.mp4)**: upload, cited answers, AI edits you approve, version history. Captions: [sealdoc-demo.srt](docs/demo/sealdoc-demo.srt).

<br />

![A document with its AI chat: answers cite the page they came from](docs/screenshots/document-chat.png)

</div>

## Features

- **Large documents, many formats.** PDF, DOCX, XLSX, PPTX, TXT, MD and CSV up to 100 MB, uploaded in resumable parts with a checksum on each. Scanned PDF pages are read with OCR, and tables in PDFs keep their columns.
- **Answers with citations.** Ask about one document, several, or a whole folder. Each citation opens the passage it came from, with the supporting lines highlighted, and can jump to that spot in the document. Select text in a document to ask about that exact passage, as in modern chat apps. Answers stream in as they are written.
- **Edits you approve.** The assistant proposes exact changes, shown as a redline. Accept to save a new version, or edit the text yourself with a review step before saving. Every version is kept and can be compared with any other, or restored. Upload a newer copy of a file and it becomes the document's next version: answers only ever come from the current version.
- **Encrypted per user.** Files, extracted text, search indexes, chat messages and even folder names are encrypted with keys derived for each user and each document. The database never holds document content in readable form.
- **Library tools.** Search across the titles and text of all your documents (on the encrypted keyword index), folders, coloured labels, rename, move, and soft delete with a scheduled purge that erases every trace, keys included.
- **Chats named by AI.** Each conversation gets a short title from its first question, as modern chat apps do.
- **Credits and administration.** Per-answer credit charging with a ledger, an admin console for users, credits, usage, model prices and an audit log, and an administrator account bootstrapped from the environment. Admins see how credits map to tokens and, with the provider's prices entered, what each credit really costs.
- **Provider choice.** OpenAI by default, Anthropic Claude as an option, and an offline mode that needs no API key, for development and tests.

## Screenshots

| Library                                                                  | Chat across a folder                                                          |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------------------- |
| ![Library with folders and labels](docs/screenshots/library.png)         | ![Folder chat with an AI-generated title](docs/screenshots/chat.png)          |
| **AI edit suggestion**                                                   | **Reviewing a hand edit**                                                     |
| ![Suggested edit shown as a redline](docs/screenshots/edit-proposal.png) | ![Review dialog with changes before saving](docs/screenshots/edit-review.png) |
| **Chats**                                                                | **Admin: models and prices**                                                  |
| ![Chat list with AI titles and delete](docs/screenshots/chat-list.png)   | ![Admin models tab](docs/screenshots/admin-models.png)                        |

## Quick start

Requirements: **Node.js 22+**, **pnpm 10** (`corepack enable`) and **Docker**.

```bash
git clone <your-repository-url> sealdoc-ai && cd sealdoc-ai
pnpm install
cp .env.example .env
pnpm db:up
pnpm dev
```

Open **http://localhost:3000** and sign in with the `ADMIN_EMAIL` and `ADMIN_PASSWORD` from `.env`.

The default configuration runs fully offline with a built-in demo model, so you can explore every screen without an API key. To get real answers, set `AI_PROVIDER=openai` and `OPENAI_API_KEY` in `.env` and restart.

The [setup guide](docs/setup.md) covers every step in detail, including secrets, real AI, tests and troubleshooting.

## How it works

```mermaid
flowchart LR
    B[Browser<br/>Next.js] -- "HTTPS, cookies + CSRF" --> A[API<br/>Express]
    A -- "encrypted parts" --> G[(MongoDB<br/>GridFS)]
    A -- "job: ids only" --> Q{{Job queue<br/>Cloud Tasks / HTTP}}
    Q --> W[Worker<br/>Express]
    W -- "extract in sandbox,<br/>OCR, chunk, embed" --> G
    A -- "question + retrieved passages" --> AI[(OpenAI /<br/>Anthropic)]
    W -- "embeddings, OCR" --> AI
```

1. **Upload.** The browser sends 8 MB parts with their SHA-256. The API checks the file type from its first bytes, encrypts each 1 MB segment with the document's own key, and streams it into GridFS.
2. **Process.** The API queues a job holding ids only. The worker decrypts the file, extracts Markdown text with page markers in a sandboxed worker thread (time and memory limits, no environment access), reads scanned pages with OCR, and refuses macros, zip bombs and mismatched types.
3. **Index.** The text is split into overlapping passages, embedded in batches, and stored encrypted: text, section path and vector, plus HMAC keyword tokens for search.
4. **Ask.** Each question retrieves the best passages (vector similarity plus keyword tokens, decrypted in memory), sends them to the model as quoted data, and streams the answer. Citations the model was not given are removed. Credits are reserved first and settled once with the real token usage.
5. **Edit.** Proposed or hand-made changes become a new version only if the document has not changed meanwhile, then the new text is re-indexed.
6. **Delete.** Deleting hides a document at once; after `PURGE_AFTER_DAYS` a nightly job erases its files, versions, passages, chat references and its wrapped key.

## Security

Security of sensitive personal data is the primary design goal.

| Area               | Control                                                                                                                                                               |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Encryption at rest | AES-256-GCM envelope encryption: master key, then per-user key, then per-document key. Each ciphertext is bound to its collection, record and field.                  |
| Key management     | Master key from Secret Manager in the cloud. Purpose-specific subkeys (HKDF) for fields and the search index. A key-recovery drill checks that backups can be opened. |
| Data isolation     | Every query goes through a user-scoped data layer that adds the owner filter and blocks cross-collection lookups. The database rejects owner-less rows.               |
| Sessions           | HttpOnly cookies, short-lived access tokens, rotating refresh tokens with reuse detection, CSRF tokens, Argon2id passwords, lockout after repeated failures.          |
| AI safety          | Retrieved text is passed as data with an anti-injection rule. The model has a single tool (propose an edit), checked against the real text before it is shown.        |
| Logging            | Ids, counts and error types only: never document text, chat text, names or keys. Admins never see document or chat content.                                           |
| Production guards  | Refuses to start with example keys or passwords, the offline AI, a database without TLS, or plain-HTTP origins.                                                       |

Every control and the test that checks it: [docs/security.md](docs/security.md).

## Configuration

All settings are environment variables, read from `.env` locally. The most important:

| Variable                        | Default           | Purpose                                                                  |
| ------------------------------- | ----------------- | ------------------------------------------------------------------------ |
| `AI_PROVIDER`                   | `fake`            | `openai` for real models, `fake` for the offline demo model              |
| `OPENAI_API_KEY`                |                   | Required with `AI_PROVIDER=openai`. Used for answers, embeddings and OCR |
| `ANTHROPIC_API_KEY`             |                   | Optional: lets the admin choose a Claude model for answers               |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` |                   | Administrator created or updated on API start                            |
| `SIGNUP_CREDITS`                | `500`             | Credits each new account starts with                                     |
| `MASTER_KEY`                    | example key       | 32-byte base64 key wrapping all user keys. Generate your own             |
| `JWT_SECRET`, `WORKER_SECRET`   | dev values        | Session signing and API-to-worker authentication                         |
| `MONGODB_URI`                   | local replica set | MongoDB 8 replica set (Atlas in production)                              |
| `PURGE_AFTER_DAYS`              | `30`              | Days before a deleted document is erased                                 |
| `OCR_MAX_PAGES`                 | `300`             | Most scanned pages read per document                                     |

The full list, with comments, is in [`.env.example`](.env.example).

## Project structure

```
apps/
  web/        Next.js 16 + Tailwind CSS frontend
  api/        Express REST and server-sent events API
  worker/     Background jobs: extraction, OCR, indexing, purge
packages/
  ai/         OpenAI, Anthropic and offline providers: chat, embeddings, OCR
  crypto/     Envelope encryption, field encryption, blind index
  db/         MongoDB connection, schemas, indexes, user-scoped data layer
  ingest/     Text extraction for every format, PDF page rendering, chunking
  jobs/       Job queues (Cloud Tasks, HTTP, in-memory) and worker auth
  storage/    Encrypted GridFS files, versions, chunks, purge
  shared/     Constants, environment validation, redacting logger
  config/     Shared TypeScript and ESLint settings
docs/         Setup, security, operations and deployment guides
scripts/      Load test
```

## Development

| Command                                              | What it does                                               |
| ---------------------------------------------------- | ---------------------------------------------------------- |
| `pnpm dev`                                           | Web (3000), API (4000) and worker (4100) with live reload  |
| `pnpm test`                                          | Unit and integration tests (in-memory MongoDB, offline AI) |
| `pnpm lint` · `pnpm typecheck` · `pnpm format:check` | Static checks                                              |
| `pnpm build`                                         | Production build of every app                              |
| `pnpm --filter @sealdoc/web e2e`                     | Playwright browser tests against a running stack           |
| `pnpm --filter @sealdoc/api admin:promote <email>`   | Give an account the admin role                             |
| `pnpm --filter @sealdoc/worker drill 20`             | Key-recovery drill on 20 sampled documents                 |

**Tech stack:** TypeScript, Node.js 22, Next.js 16, React 19, Tailwind CSS, Express, MongoDB 8 with GridFS, Turborepo, pnpm, Vitest, Playwright.

## Deployment

The live app runs on Google Cloud Run: web app, API and a private worker, with jobs on Cloud Tasks, keys in Secret Manager and MongoDB Atlas. One `Dockerfile` builds all three (`--build-arg APP=api|worker|web`), on Cloud Build (`cloudbuild.yaml`). The web app forwards `/api` to the API so the browser sees one site and the strict session cookies work.

See [docs/deploy-production.md](docs/deploy-production.md) for how the live app is set up and rolled out, [docs/deploy-staging.md](docs/deploy-staging.md) for the GitHub Actions staging setup and [docs/operations.md](docs/operations.md) for backups, the key-recovery drill and the purge schedule.

## Documentation

- [Setup guide](docs/setup.md): from a fresh machine to a running app
- [Security](docs/security.md): controls and how each is verified
- [Operations](docs/operations.md): backups, key recovery, purge, load testing
- [Production](docs/deploy-production.md): the live Google Cloud setup and how to roll out
- [Staging](docs/deploy-staging.md): Google Cloud staging setup with GitHub Actions
