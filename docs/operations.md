# Operations

## Backups

Atlas holds all data: rows, encrypted files (GridFS) and wrapped keys. Everything in it is
ciphertext apart from ids, sizes, dates and status fields.

1. In Atlas, turn on **Continuous Cloud Backup** for the cluster (point-in-time restore).
2. Keep at least 7 days of point-in-time and 4 weekly snapshots.
3. The master key is **not** in the database. It lives in Secret Manager
   (`sealdoc-master-key`). Never destroy old versions of it: keys wrapped by an old
   version need that version. Without the master key no backup can be opened.
4. Keep a second copy of the master key offline (for example, printed and sealed, or in a
   separate cloud account's secret store) with access limited to two named people.

## Key-recovery drill (quarterly, and after any key change)

The drill proves that a backup and the master key together still open documents. It
prints counts and ids only, never content.

1. In Atlas, restore the latest snapshot to a **new temporary cluster**.
2. From a machine allowed to reach it, with the master key from Secret Manager:

   ```bash
   cd apps/worker
   MONGODB_URI='<restored cluster URI>' MONGODB_DB_NAME=sealdoc_staging \
   KEY_PROVIDER=secret-manager \
   MASTER_KEY_SECRET=projects/<project>/secrets/sealdoc-master-key/versions/latest \
   WORKER_SECRET=drill-only-not-used-for-anything-123 \
   pnpm drill 50
   ```

3. It samples 50 ready documents and for each one unwraps the user key and document key,
   decrypts the original file and checks it against its stored content HMAC, then
   decrypts the current version and every chunk. Expect `"failures": []` and exit code 0.
4. Write the date, snapshot time, sample size and result in your operations log.
5. Delete the temporary cluster.

Drill run in development (part 19): 10 of 10 documents opened, including three 100 MB
files; with a random master key, 0 of 3 opened and the drill exited with code 1.

## Nightly purge

Cloud Scheduler calls the worker's `/jobs/purge` at 03:17 UTC (setup in
`docs/deploy-staging.md`, step 5c). Check the worker logs for `purge finished` with the
count. If it fails, it simply runs again the next night; a purge cut short resumes safely.

## Load test

```bash
node scripts/load-test.mjs --users 3 --mb 100 --api https://api.staging.example.com --origin https://staging.example.com
```

It creates throwaway accounts (registration rate limits apply), uploads one large text
file per user at the same time, and waits for processing.

Results in development (one machine, offline AI provider), December 2026:

| Test                         | Upload   | Processing | Worker peak memory |
| ---------------------------- | -------- | ---------- | ------------------ |
| 1 file, 100 MB               | 1.6 s    | 62 s       | 862 MB             |
| 3 files at once, 100 MB each | 3 s each | 155 s each | 2.1 GB             |

Before part 19's streaming change one 100 MB file needed 3.8 GB, which would not have fit
two jobs in the worker's 4 GiB. Indexing now works in batches of 64 chunks.

With real OpenAI embeddings a 100 MB text file is about 45,000 chunks and roughly 27
million embedding tokens, so processing takes longer and depends on your OpenAI rate
limits. Run the load test once on staging with real keys before launch.

## Rotating the master key

Add a new version of `sealdoc-master-key` in Secret Manager. New user keys use it; old
ones keep working because each wrapped key records its version. Do not disable or
destroy old versions. Run the drill afterwards.

## If a key leaks

- **JWT secret:** add a new version and redeploy the API. Everyone is signed out.
- **Worker secret (local only):** change it in `.env` for the API and worker.
- **OpenAI or Anthropic key:** revoke it at the provider, add a new secret version,
  redeploy.
- **Master key:** treat as a full incident. Every wrapped key must be re-wrapped under a
  new master key; there is no tool for that yet.
