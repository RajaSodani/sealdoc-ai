# SealdocAI

A private document vault with an AI assistant. Users upload documents (PDF, DOCX, XLSX, PPTX, TXT, MD, CSV, up to 100 MB), every file and its extracted text is encrypted with a key unique to that user, and a chatbot answers questions about one file, several files or a folder, with page citations.

## Repository layout

```
apps/
  web/       Next.js + Tailwind frontend (Firebase App Hosting)
  api/       Express REST + SSE API (Cloud Run)
  worker/    Background jobs: extraction, OCR, embeddings, purge (Cloud Run + Cloud Tasks)
packages/
  shared/    Constants, Zod schemas and types used by every app
  config/    Shared tsconfig and ESLint settings
```

More packages (`db`, `crypto`, `ai`, `ingest`) arrive in later parts.

## Requirements

- Node.js 22 (see `.nvmrc`)
- pnpm 10 (`corepack enable` picks the version pinned in `package.json`)

## Commands

| Command          | What it does                                                 |
| ---------------- | ------------------------------------------------------------ |
| `pnpm install`   | Install all dependencies                                     |
| `pnpm dev`       | Start web (port 3000), API (4000) and worker (4100) together |
| `pnpm lint`      | ESLint in every package                                      |
| `pnpm typecheck` | TypeScript checks in every package                           |
| `pnpm test`      | Vitest in every package                                      |
| `pnpm build`     | Production build of every app                                |
| `pnpm format`    | Format the repo with Prettier                                |

Health checks once `pnpm dev` is running: `http://localhost:4000/health` and `http://localhost:4100/health`.

## Development parts

Phase 1 is delivered in 19 reviewable parts, one pull request each. This branch is **part 1: repo scaffold**.
