# Production deploy

The live app is at **https://sealdoc-ai.rajasodani.com**. It runs on Google Cloud project
`sealdoc-prod`. Pushing to GitHub does not deploy it: images are built with Cloud Build
and rolled out with `gcloud`, as below.

| Piece      | Where                                                                                    |
| ---------- | ---------------------------------------------------------------------------------------- |
| Web app    | Cloud Run `sealdoc-web` in `asia-southeast1` (serves the custom domain)                  |
| Web app    | Cloud Run `sealdoc-web` in `asia-south1` (the original `*.run.app` address, kept)        |
| API        | Cloud Run `sealdoc-api` in `asia-south1` (public, reached by the browser through `/api`) |
| Worker     | Cloud Run `sealdoc-worker` in `asia-south1` (private, called by Cloud Tasks with OIDC)   |
| Jobs       | Cloud Tasks queue `sealdoc-ingest`; Cloud Scheduler `sealdoc-purge` nightly at 03:17 UTC |
| Database   | MongoDB Atlas; API and worker leave through Cloud NAT on one fixed IP on the allowlist   |
| Secrets    | Secret Manager (`sealdoc-*`)                                                             |
| Images     | Artifact Registry `asia-south1-docker.pkg.dev/sealdoc-prod/sealdoc`                      |
| Domain DNS | Cloudflare: `sealdoc-ai` CNAME `ghs.googlehosted.com`, **DNS only** (not proxied)        |

## Why the web app forwards `/api`

Session cookies are `SameSite=Strict`, so the browser must see the web app and the API on
one site. The web image is built with `NEXT_PUBLIC_API_URL=/api`, and its route handler
(`apps/web/src/app/api/[...path]/route.ts`) streams each call to `API_INTERNAL_URL`. The
API therefore runs with `API_PUBLIC_PATH=/api` (refresh cookie path) and `TRUST_PROXY=2`
(two Google front ends before it).

The custom domain is served from `asia-southeast1` only because Cloud Run domain mapping
is not offered in `asia-south1`. The extra hop to the API in Mumbai is small.

## Addresses the API accepts

- `WEB_ORIGIN`: the main address. Links the app gives out (password reset) use it.
- `EXTRA_WEB_ORIGINS`: the other addresses serving the same web app, comma separated. They
  pass the CORS and Origin checks and nothing else.

Every other origin gets no CORS headers and a 403 on state-changing calls.

## Settings

Plain values are set on the service; secrets are references to Secret Manager.

| Setting                                         | API                                                | Worker |
| ----------------------------------------------- | -------------------------------------------------- | ------ |
| `NODE_ENV`                                      | `production`                                       | same   |
| `WEB_ORIGIN`                                    | `https://sealdoc-ai.rajasodani.com`                | same   |
| `EXTRA_WEB_ORIGINS`                             | the two `sealdoc-web` `*.run.app` URLs             |        |
| `API_PUBLIC_PATH` / `TRUST_PROXY`               | `/api` / `2`                                       |        |
| `MONGODB_URI`                                   | secret `sealdoc-mongodb-uri`, version 3            | same   |
| `MONGODB_DB_NAME`                               | `sealdoc`                                          | same   |
| `KEY_PROVIDER`                                  | `secret-manager`                                   | same   |
| `MASTER_KEY_SECRET`                             | `sealdoc-master-key/versions/latest`               | same   |
| `JWT_SECRET`                                    | secret `sealdoc-jwt-secret`                        |        |
| `JOB_QUEUE` / `JOB_AUTH`                        | `cloud-tasks` / `oidc`                             | same   |
| `WORKER_URL`, `TASKS_QUEUE`, `TASKS_INVOKER_SA` | the worker, `sealdoc-ingest`, `sealdoc-tasks`      | same   |
| `AI_PROVIDER` / `OPENAI_API_KEY`                | `openai` / secret `sealdoc-openai-key`             | same   |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD`                | your admin email / secret `sealdoc-admin-password` |        |
| `SIGNUP_CREDITS`, `PURGE_AFTER_DAYS`            | `100`, `30`                                        |        |
| `OCR_MAX_PAGES`                                 |                                                    | `300`  |

The web services have one setting: `API_INTERNAL_URL`, the API's `*.run.app` address.

To look at or change them: Cloud Console, Cloud Run, the service, **Revisions** (read) or
**Edit & deploy new revision**, **Variables & Secrets** (change). Add a password or key
with "Reference a secret", never as a plain value.

## Rolling out a change

```bash
TAG=v$(date +%Y%m%d%H%M)
IMG=asia-south1-docker.pkg.dev/sealdoc-prod/sealdoc

# Build only what changed (API and worker share packages; rebuild both if unsure).
gcloud builds submit --project sealdoc-prod --region asia-south1 --config cloudbuild.yaml \
  --substitutions _APP=api,_TARGET=service,_IMAGE=$IMG/sealdoc-api:$TAG .
gcloud builds submit --project sealdoc-prod --region asia-south1 --config cloudbuild.yaml \
  --substitutions _APP=worker,_TARGET=service,_IMAGE=$IMG/sealdoc-worker:$TAG .
gcloud builds submit --project sealdoc-prod --region asia-south1 --config cloudbuild.yaml \
  --substitutions _APP=web,_TARGET=web,_IMAGE=$IMG/sealdoc-web:$TAG .

gcloud run deploy sealdoc-api    --project sealdoc-prod --region asia-south1 --image $IMG/sealdoc-api:$TAG
gcloud run deploy sealdoc-worker --project sealdoc-prod --region asia-south1 --image $IMG/sealdoc-worker:$TAG
# The web app runs in two regions: update both.
gcloud run deploy sealdoc-web --project sealdoc-prod --region asia-southeast1 --image $IMG/sealdoc-web:$TAG
gcloud run deploy sealdoc-web --project sealdoc-prod --region asia-south1     --image $IMG/sealdoc-web:$TAG
```

`gcloud run deploy` with only `--image` keeps every setting and secret. Check afterwards:
`https://sealdoc-ai.rajasodani.com/api/ready` should answer `{"status":"ready"}`.

## Rotating the database password

The services are pinned to a numbered version of `sealdoc-mongodb-uri`, not `latest`.

1. Change the password in Atlas. If it has characters such as `@ : / ? # %`, URL-encode
   them in the connection string, or the services fail to start (`MongoParseError`).
2. Add the new string as a secret version (piped from a prompt, never pasted in a file).
3. Point both services at it:
   `gcloud run services update sealdoc-api --region asia-south1 --update-secrets MONGODB_URI=sealdoc-mongodb-uri:N`
   and the same for `sealdoc-worker`.
4. Check `/api/ready`, then disable the old version.
