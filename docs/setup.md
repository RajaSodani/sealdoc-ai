# Setup guide

This guide takes you from a fresh machine to a running SealdocAI with an admin account, real AI answers, and passing tests. Allow about 15 minutes.

- [1. Install the prerequisites](#1-install-the-prerequisites)
- [2. Get the code and install dependencies](#2-get-the-code-and-install-dependencies)
- [3. Configure your environment](#3-configure-your-environment)
- [4. Start the database and the app](#4-start-the-database-and-the-app)
- [5. Sign in as the administrator](#5-sign-in-as-the-administrator)
- [6. Try it out](#6-try-it-out)
- [7. Switch to real AI](#7-switch-to-real-ai)
- [8. Run the checks](#8-run-the-checks)
- [9. Everyday commands](#9-everyday-commands)
- [10. Troubleshooting](#10-troubleshooting)
- [11. Going to production](#11-going-to-production)

## 1. Install the prerequisites

| Tool    | Version             | Check with      |
| ------- | ------------------- | --------------- |
| Node.js | 22 or newer         | `node -v`       |
| pnpm    | 10 (pinned by repo) | `pnpm -v`       |
| Docker  | Desktop or Engine   | `docker info`   |
| Git     | any recent          | `git --version` |

**Node.js 22.** The repository pins it in `.nvmrc`. With [nvm](https://github.com/nvm-sh/nvm):

```bash
nvm install 22
nvm use 22
```

Older Node versions fail at start with `ERR_MODULE_NOT_FOUND`, so check `node -v` before going further.

**pnpm.** Corepack ships with Node and installs the exact version the repository pins:

```bash
corepack enable
```

**Docker.** Install [Docker Desktop](https://www.docker.com/products/docker-desktop/) (macOS, Windows) or Docker Engine (Linux), and start it. Docker runs the local MongoDB. If you already run MongoDB 8 as a replica set, you can skip Docker and point `MONGODB_URI` at it.

## 2. Get the code and install dependencies

```bash
git clone <your-repository-url> sealdoc-ai
cd sealdoc-ai
pnpm install
```

`pnpm install` installs every app and package in the monorepo in one go.

## 3. Configure your environment

All settings live in one `.env` file at the repository root. Start from the example:

```bash
cp .env.example .env
```

The example works as it is for a local trial: offline AI, a local database and development keys. Change these before you rely on it:

| Setting          | What to put there                                                                              |
| ---------------- | ---------------------------------------------------------------------------------------------- |
| `ADMIN_EMAIL`    | The email you will sign in with as administrator                                               |
| `ADMIN_PASSWORD` | At least 12 characters. The API creates or updates this account when it starts                 |
| `SIGNUP_CREDITS` | Credits each new account starts with. One question sets aside about 10                         |
| `MASTER_KEY`     | Your own key: `openssl rand -base64 32`. Keep a copy: without it, no document can be decrypted |
| `JWT_SECRET`     | Your own value: `openssl rand -base64 48`                                                      |
| `WORKER_SECRET`  | Your own value: `openssl rand -base64 48`                                                      |

> **Keep `MASTER_KEY` safe.** Every user key is wrapped by it. If you lose it, every stored document is unreadable. If you change it, existing documents can no longer be opened.

`.env` is ignored by Git. Never commit it.

## 4. Start the database and the app

```bash
pnpm db:up
pnpm dev
```

`pnpm db:up` starts MongoDB 8 in Docker as a one-node replica set (needed for transactions) and waits until it is ready. Data persists in a Docker volume between restarts.

`pnpm dev` starts three processes together:

| Process | URL                   | Purpose                               |
| ------- | --------------------- | ------------------------------------- |
| Web     | http://localhost:3000 | The app you use in the browser        |
| API     | http://localhost:4000 | Accounts, documents, chat, admin      |
| Worker  | http://localhost:4100 | Text extraction, OCR, indexing, purge |

Check that the API and worker can reach the database:

```bash
curl localhost:4000/ready
curl localhost:4100/ready
```

Both should print `{"status":"ready"}`.

## 5. Sign in as the administrator

Open http://localhost:3000 and sign in with `ADMIN_EMAIL` and `ADMIN_PASSWORD`. The **Admin** link appears in the left menu.

How the admin account works:

- On every start, the API makes sure that account exists, is active, has the admin role and uses the password from `.env`.
- To change the admin password, edit `ADMIN_PASSWORD` and restart `pnpm dev`. The account is signed out everywhere.
- Leave both variables empty to manage admins by hand instead:

  ```bash
  pnpm --filter @sealdoc/api admin:promote someone@example.com
  pnpm --filter @sealdoc/api admin:promote someone@example.com --demote
  ```

  Admins can also promote other users from **Admin, Users**.

Other people create their own accounts at http://localhost:3000/register.

## 6. Try it out

1. **Library:** drop a PDF, Word, Excel, PowerPoint, text, Markdown or CSV file (up to 100 MB). It shows **Ready** once it has been read and indexed. Use the search bar to find any title or passage across all your documents.
2. **Ask about it:** open the document and select **Start a chat**. Answers cite their sources: select a citation to read the passage, then **Show in document** to see it highlighted in place. Select any text in the document to ask about that part: it appears above the chat box as the passage your question is about.
3. **Edit it:** select **Edit** to change the text yourself and review the changes before saving, or ask the AI for an edit and accept or reject its suggestion. Every change is a new version under **Versions**, where you can compare any two versions or restore one. Got a newer copy of the file? Select **Upload new version** on the document.
4. **Chat across documents:** on the **Chat** page, pick several documents or a whole folder.
5. **Admin:** top up credits, suspend users, issue password reset links, set model prices and choose which model answers. Enter each provider's own price per million tokens in **Admin, Models** to see what a credit costs you.

With the default `AI_PROVIDER=fake`, answers are placeholders that cite the best passage. To try an edit offline, ask: `change "old text" to "new text"`.

## 7. Switch to real AI

1. Create an API key at [platform.openai.com](https://platform.openai.com/api-keys).
2. In `.env`:

   ```bash
   AI_PROVIDER=openai
   OPENAI_API_KEY=sk-...
   ```

3. Optionally add `ANTHROPIC_API_KEY=...` so an admin can choose a Claude model for answers.
4. Restart `pnpm dev`.

OpenAI is used for answers (by default), embeddings and OCR of scanned pages, so the OpenAI key is required even when answers come from Claude.

Users do not choose a model. The administrator picks the one used for every answer in **Admin, Models** (tick **Used for all answers**). Models without an API key on the server are marked **No API key** and cannot be chosen.

**Re-index after switching.** Documents uploaded in offline mode have offline embeddings, so semantic search works poorly on them until they are re-indexed. Upload them again, or make any small edit with **Edit**, which re-indexes the document.

**Costs.** OpenAI bills per use. The credits users see are separate: in **Admin, Models**, enter the provider's price per million tokens next to each model's credit prices. The model dialog then shows what one credit buys in tokens and what it costs you, and **Admin, Usage** shows the provider cost of real usage.

## 8. Run the checks

```bash
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

`pnpm test` needs no running database: the tests start an in-memory MongoDB (downloaded once, then cached) and use the offline AI.

**Browser tests** (Playwright) run against the running stack and expect the offline AI:

```bash
# in .env: AI_PROVIDER=fake and RATE_LIMIT_REGISTER_PER_HOUR=100, then restart pnpm dev
pnpm --filter @sealdoc/web exec playwright install chromium
pnpm --filter @sealdoc/web e2e
```

## 9. Everyday commands

| Command                                            | What it does                                          |
| -------------------------------------------------- | ----------------------------------------------------- |
| `pnpm dev`                                         | Start web, API and worker with live reload            |
| `pnpm db:up` / `pnpm db:down`                      | Start or stop MongoDB (data is kept)                  |
| `pnpm test`                                        | Unit and integration tests for every package          |
| `pnpm --filter @sealdoc/web e2e`                   | Browser tests against the running stack               |
| `pnpm --filter @sealdoc/api admin:promote <email>` | Give an account the admin role (`--demote` to remove) |
| `pnpm --filter @sealdoc/worker drill 20`           | Key-recovery drill: open 20 sampled documents         |
| `node scripts/load-test.mjs --users 3 --mb 100`    | Upload large files from several users at once         |

To wipe all local data and start fresh: `docker compose down -v`, then `pnpm db:up`.

## 10. Troubleshooting

| Symptom                                                  | Cause and fix                                                                                                  |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `ERR_MODULE_NOT_FOUND` on start                          | Node is older than 22. Run `nvm use 22`, then `pnpm install`.                                                  |
| `EADDRINUSE` on port 3000, 4000 or 4100                  | An earlier `pnpm dev` is still running. Find it with `lsof -i :4000` and stop it.                              |
| `failed to start` with `problems: [...]`                 | A setting in `.env` is missing or invalid; the message names it. Example: `SIGNUP_CREDITS must be at least 1`. |
| `NotReplicaSetError` or `ECONNREFUSED 27017`             | MongoDB is not running or not a replica set. Run `pnpm db:up` and make sure Docker is running.                 |
| "You have run out of credits"                            | One question sets aside about 10 credits. Raise `SIGNUP_CREDITS` for new accounts, or top up in Admin.         |
| Answers are "Based on the documents, here is the answer" | You are on the offline AI (`AI_PROVIDER=fake`). See [Switch to real AI](#7-switch-to-real-ai).                 |
| "The AI service is not set up correctly"                 | The provider refused the API key. Check `OPENAI_API_KEY` and restart.                                          |
| "The AI account has run out of quota"                    | Add billing credit to your OpenAI account.                                                                     |
| A document stays on "Processing"                         | Check the worker output in the `pnpm dev` terminal. Failed documents can be retried from the library.          |
| Signed out after changing `ADMIN_PASSWORD`               | Expected: changing the password signs the admin out everywhere.                                                |

## 11. Going to production

The app refuses to start in production with unsafe settings: the example master key or admin password, the offline AI, a database without TLS, or plain HTTP origins.

- **Deployment** on Google Cloud (Cloud Run, Cloud Tasks, Secret Manager, Firebase App Hosting): [deploy-staging.md](deploy-staging.md)
- **Security controls** and how each is verified: [security.md](security.md)
- **Operations** (backups, key-recovery drill, nightly purge, load test results): [operations.md](operations.md)

In the cloud, put `ADMIN_PASSWORD`, `MASTER_KEY` (or `MASTER_KEY_SECRET`), `JWT_SECRET` and the AI keys in Secret Manager, not in plain environment variables.
