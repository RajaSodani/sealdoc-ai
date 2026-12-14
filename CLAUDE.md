# CLAUDE.md

Guidance for AI coding agents working in this repository. Read it before changing code.

## What this is

SealdocAI: a private document vault with an AI assistant. Users upload documents (PDF, DOCX, XLSX, PPTX, TXT, MD, CSV, up to 100 MB), ask questions answered with page citations, and approve AI-proposed edits. **Security of sensitive personal data is the first priority**: every file, text, index entry and chat message is encrypted per user.

TypeScript monorepo (pnpm workspaces + Turborepo), Node.js 22:

- `apps/web`: Next.js 16 + React 19 + Tailwind. **Next.js 16 differs from older versions**: read `apps/web/AGENTS.md` and the docs in `node_modules/next/dist/docs/` before changing web code.
- `apps/api`: Express REST + server-sent events. Owns the schema (`ensureIndexes` on start).
- `apps/worker`: background jobs (ingest, reindex, purge).
- `packages/*`: `ai`, `crypto`, `db`, `ingest`, `jobs`, `storage`, `shared`, `config`.

## Commands

```bash
pnpm install          # once
pnpm db:up            # local MongoDB replica set in Docker
pnpm dev              # web :3000, API :4000, worker :4100
pnpm test             # all packages; in-memory MongoDB + offline AI, no services needed
pnpm lint && pnpm typecheck && pnpm format:check
pnpm build
pnpm --filter @sealdoc/api exec vitest run src/chat     # one test folder
pnpm --filter @sealdoc/web e2e                           # Playwright; needs AI_PROVIDER=fake
```

Run `pnpm format` before finishing. A change is done when format, lint, typecheck and tests pass.

## Rules that must not be broken

1. **Data access goes through `forUser(db, userId)`** (`packages/db/src/scoped.ts`), with `userId` from the verified session (`authOf(req)`), never from the request body or query. It adds the owner filter, stamps inserts and blocks cross-collection aggregation stages. Use raw `collection()` only for admin, auth and system code, and never to read another user's content.
2. **Everything a user writes is encrypted.** Use the helpers (`sealText`, `encryptText`/`decryptText` with a field context `{collection, id, field}`). Document content uses the document key (`documentKey(keys, doc)`); messages, titles, folder and label names use the user's fields key. Never store user text, file names or titles in plain form. Wipe keys with `wipe()` in `finally`.
3. **Logs hold ids, counts and error types only.** Never log document text, chat text, titles, emails, prompts, API keys or provider error messages (they can quote keys). `ProviderError` keeps only the provider's short code.
4. **Admins never see content.** Admin routes return users, credits, usage, models and audit entries only.
5. **Never commit secrets.** `.env` is ignored. Example values for `MASTER_KEY` and `ADMIN_PASSWORD` are refused in production; keep it that way.
6. **Do not commit or push.** The repository owner commits. Leave changes in the working tree and suggest a short commit message.

## Architecture notes

- **Keys:** master key, then per-user key (wrapped by the master key), then per-document key (wrapped by the user key). HKDF subkeys per purpose (`fields`, `blind-index`). AES-256-GCM, bound to collection, record and field.
- **Uploads:** 8 MB parts with SHA-256, encrypted into 1 MB GridFS segments. Abandoned uploads are removed after 24 hours.
- **Ingest (worker):** extract in a `worker_threads` sandbox (time and memory limits, no env), OCR empty PDF pages, save version 1, then chunk and embed in streaming batches of 64. Jobs carry ids only. PDF text is rebuilt from piece positions (`pageLines`): wide gaps split cells, and runs of lines with the same cell count become Markdown tables.
- **Chat (`apps/api/src/chat`):** retrieval = cosine similarity on decrypted embeddings + blind-index keyword score; sources go to the model inside `<source>` tags as data; `checkCitations` drops citations of sources the model was not given. The only tool is `propose_edit`, validated with `applyChanges` (each `before` must occur exactly once). Credits are reserved before the call and settled once (`message:<id>` idempotency key). The first question also asks the model for a chat title (`titlePrompt`, `cleanTitle`), in parallel with the answer. `checkCitations` also accepts grouped markers (`[S1, S3]`, `【S1】`). In the web app a citation chip opens the passage (`GET /documents/:id/passages/:chunkId`); "Show in document" hands the passage to the document page in memory only (`lib/citation-target.ts`), never in the URL or browser storage, and `lib/cite-match.ts` picks the lines to highlight. Selecting document text sets a quote (`lib/selection.ts`, memory only) that the chat sends as `quote`; the API stores it encrypted (`quote.textEnc`), wraps it in `<selection>` for the model (`withQuote`), searches with it, and purge clears it.
- **Models:** users do not choose. Every answer uses the admin's default model (`defaultModel` in `credits/ledger.ts`). The catalogue is seeded by `seedModels`; prices are edited in Admin, Models, with the provider's own price (`costPer1mInputUsd`/`costPer1mOutputUsd`, optional) used only to show what a credit costs. Web credit maths lives in `apps/web/src/lib/credits.ts` and must match `creditCost` in the API.
- **Versions:** `createVersion` only succeeds if the document is still on the expected version (optimistic concurrency), then queues `reindex`. Hand edits use `PUT /documents/:id/content` with `If-Match`. A newer file is uploaded with `replacesId`: a hidden upload row (`replaces`) that the worker reads, re-encrypts under the target's key and folds in as version N+1 (`source: 'upload'`), then deletes. Retrieval and search use only the current version's chunks; a document whose current version is not indexed yet gives no passages (`markIndexing`).
- **Search:** `POST /documents/search` (`documents/search.ts`): titles decrypted per request, text through the blind index on current-version chunks, best passage decrypted for the snippet. The library opens a result with the same in-memory highlight hand-off as citations.
- **Delete:** soft delete sets `deletedAt` and `purgeAfter`; the worker's `/jobs/purge` (Cloud Scheduler, nightly) erases everything including the wrapped key.
- **Admin bootstrap:** `ensureAdminFromEnv` runs at API start from `ADMIN_EMAIL` / `ADMIN_PASSWORD`; the environment is the source of truth for that account.

## AI provider gotchas

- `AI_PROVIDER=fake` (default) is an offline model used by every test: bag-of-words embeddings, answers cite the first source, `change "a" to "b"` proposes an edit, titles are the question's first content words. Tests script it with `ctx.ai.fake.script = { text, tool, fail }`.
- **GPT-6 models reject function tools on Chat Completions while reasoning is on.** The OpenAI adapter sends `reasoning_effort: "none"` when tools are present and for `purpose: 'title'` calls. Keep that, or move to the Responses API.
- OpenAI is required for embeddings and OCR even when answers come from Claude.
- Changing `OPENAI_EMBEDDING_MODEL` or its dimensions means every document must be re-indexed.

## Code conventions

- Strict TypeScript with `exactOptionalPropertyTypes`: build objects with conditional spreads (`...(x ? { x } : {})`) rather than `x: undefined`.
- Validate every request body with Zod `.strict()` schemas via `parse()`; errors map to stable codes (`HttpError(status, 'snake_case_code')`), and the web app turns codes into plain-language messages in `apps/web/src/lib/api.ts`.
- Web: no `window.alert/confirm/prompt`; use `Modal`, `FormDialog`, `ConfirmDialog`, `TextDialog` from `components/dialog.tsx`. Markdown is rendered with react-markdown + remark-gfm, never raw HTML. The lint rule `react-hooks/set-state-in-effect` is on: load data in effects with `void Promise.resolve().then(load)`. `Markdown` memoises its element map; keep it that way, or every re-render remounts the document text and loses highlights.
- Tests sit next to the code (`*.test.ts`). API tests use `startHarness()` from `apps/api/src/test/harness.ts` (fresh in-memory database per harness). Add a test for every behaviour change, including the failure path.
- Comments explain why, in plain sentences. User-facing text is short, plain English.

## Docs to keep in sync

`README.md`, `docs/setup.md`, `docs/security.md` (controls table: add a row with its test when adding a control), `docs/operations.md`, `docs/deploy-production.md`, `docs/deploy-staging.md`, and `.env.example` (every new variable, with a comment).
