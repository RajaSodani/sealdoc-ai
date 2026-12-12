# SealdocAI

A private document vault with an AI assistant. Users upload documents (PDF, DOCX, XLSX, PPTX, TXT, MD, CSV, up to 100 MB), every file and its extracted text is encrypted with a key unique to that user, and a chatbot answers questions about one file, several files or a folder, with page citations.

## Repository layout

```
apps/
  web/       Next.js + Tailwind frontend (Firebase App Hosting)
  api/       Express REST + SSE API (Cloud Run)
  worker/    Background jobs: extraction, OCR, embeddings, purge (Cloud Run + Cloud Tasks)
packages/
  shared/    Constants, Zod schemas (including environment validation) and types used by every app
  db/        MongoDB connection, collection types, indexes and the user-scoped data layer
  config/    Shared tsconfig and ESLint settings
```

More packages (`crypto`, `ai`, `ingest`) arrive in later parts.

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

| Command          | What it does                                                 |
| ---------------- | ------------------------------------------------------------ |
| `pnpm install`   | Install all dependencies                                     |
| `pnpm db:up`     | Start local MongoDB (Docker, one-node replica set)           |
| `pnpm db:down`   | Stop local MongoDB (data stays in a Docker volume)           |
| `pnpm dev`       | Start web (port 3000), API (4000) and worker (4100) together |
| `pnpm lint`      | ESLint in every package                                      |
| `pnpm typecheck` | TypeScript checks in every package                           |
| `pnpm test`      | Vitest in every package                                      |
| `pnpm build`     | Production build of every app                                |
| `pnpm format`    | Format the repo with Prettier                                |

Once `pnpm dev` is running, `/health` on ports 4000 and 4100 says the process is up and `/ready` says it can reach MongoDB.

Tests need no running database: `packages/db` starts an in-memory MongoDB (downloaded once, then cached).

## Data access rule

Route handlers read and write user data only through `forUser(db, userId)` from `@sealdoc/db`, with `userId` taken from the verified session, never from the request. Every query is limited to that user's rows, inserts are stamped with the owner, and the owner can never be changed. MongoDB also rejects any row in a user-owned collection that has no `userId`.

## Development parts

Phase 1 is delivered in 19 reviewable parts, one pull request each. Done so far: **part 1, repo scaffold** and **part 2, config and data layer**.
