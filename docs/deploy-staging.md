# Staging deploy

Staging runs on Google Cloud:

| Piece         | Where                                            |
| ------------- | ------------------------------------------------ |
| Web app       | Firebase App Hosting, from `apps/web`            |
| API           | Cloud Run service `sealdoc-api` (public)         |
| Worker        | Cloud Run service `sealdoc-worker` (private)     |
| Database      | MongoDB Atlas, same region as Cloud Run          |
| Secrets       | Secret Manager                                   |
| Images        | Artifact Registry                                |
| GitHub to GCP | Workload Identity Federation (no keys in GitHub) |

`.github/workflows/deploy-staging.yml` builds both images and deploys them on every push
to `main`. App Hosting deploys the web app on its own when `main` changes. The workflow
skips until the GitHub variables below exist.

Everything below is done once. Run the commands in Cloud Shell or anywhere `gcloud` is
signed in as a project owner. Never paste a secret value into a file, a chat or an issue:
the commands pipe them straight into Secret Manager.

## 1. Names used below

```bash
export PROJECT_ID=your-staging-project
export REGION=asia-south1
export REPO=sealdoc
export GH_REPO=RajaSodani/sealdoc-ai
gcloud config set project "$PROJECT_ID"
```

## 2. Domains (required)

The session cookies are `SameSite=Strict`, so the browser sends them only when the web
app and the API are on the same site. The default `*.hosted.app` and `*.run.app`
addresses are different sites, and sign-in would not work across them. Use one domain you
own:

- Web: `staging.example.com` (custom domain in App Hosting)
- API: `api.staging.example.com` (Cloud Run domain mapping, or a load balancer)

Set `STAGING_WEB_ORIGIN` to `https://staging.example.com` and `NEXT_PUBLIC_API_URL` in
`apps/web/apphosting.yaml` to `https://api.staging.example.com`.

## 3. APIs and the image registry

```bash
gcloud services enable run.googleapis.com artifactregistry.googleapis.com \
  secretmanager.googleapis.com iamcredentials.googleapis.com cloudtasks.googleapis.com \
  compute.googleapis.com firebaseapphosting.googleapis.com

gcloud artifacts repositories create "$REPO" --repository-format=docker --location="$REGION"
```

## 4. Secrets

```bash
# 32 random bytes, base64. Wraps every user key: losing it loses all data.
openssl rand -base64 32 | gcloud secrets create sealdoc-master-key --data-file=-
openssl rand -base64 48 | gcloud secrets create sealdoc-jwt-secret --data-file=-

# The Atlas connection string (mongodb+srv://...). Type it at the prompt, then Ctrl-D.
gcloud secrets create sealdoc-mongodb-uri --data-file=-

# OpenAI API key (chat, embeddings and reading scanned pages). Paste it, then Ctrl-D.
gcloud secrets create sealdoc-openai-key --data-file=-

# Optional: an Anthropic key adds Claude models to the model picker. Paste it, then Ctrl-D.
# Then set the GitHub variable ANTHROPIC_ENABLED=true so the API deploy mounts it.
gcloud secrets create sealdoc-anthropic-key --data-file=-
```

Never paste these keys into chat, a document or the repository: only into the prompt above.

To rotate the master key, add a new version. Keys wrapped by older versions still open,
because each wrapped key records the exact version it used. Do not destroy old versions.

## 5. Service accounts

```bash
gcloud iam service-accounts create sealdoc-api --display-name="SealdocAI API"
gcloud iam service-accounts create sealdoc-worker --display-name="SealdocAI worker"
gcloud iam service-accounts create sealdoc-deploy --display-name="SealdocAI GitHub deploy"

API_SA=sealdoc-api@$PROJECT_ID.iam.gserviceaccount.com
WORKER_SA=sealdoc-worker@$PROJECT_ID.iam.gserviceaccount.com
DEPLOY_SA=sealdoc-deploy@$PROJECT_ID.iam.gserviceaccount.com

# Runtime: each service reads only the secrets it needs.
for s in sealdoc-master-key sealdoc-mongodb-uri; do
  for sa in $API_SA $WORKER_SA; do
    gcloud secrets add-iam-policy-binding $s --member="serviceAccount:$sa" \
      --role=roles/secretmanager.secretAccessor
  done
done
gcloud secrets add-iam-policy-binding sealdoc-jwt-secret --member="serviceAccount:$API_SA" \
  --role=roles/secretmanager.secretAccessor
for sa in $API_SA $WORKER_SA; do
  gcloud secrets add-iam-policy-binding sealdoc-openai-key --member="serviceAccount:$sa" \
    --role=roles/secretmanager.secretAccessor
done
# Only if you created the Anthropic key:
gcloud secrets add-iam-policy-binding sealdoc-anthropic-key --member="serviceAccount:$API_SA" \
  --role=roles/secretmanager.secretAccessor

# Deploy: push images, deploy Cloud Run, act as the two runtime accounts.
gcloud projects add-iam-policy-binding "$PROJECT_ID" --member="serviceAccount:$DEPLOY_SA" \
  --role=roles/run.admin
gcloud artifacts repositories add-iam-policy-binding "$REPO" --location="$REGION" \
  --member="serviceAccount:$DEPLOY_SA" --role=roles/artifactregistry.writer
for sa in $API_SA $WORKER_SA; do
  gcloud iam service-accounts add-iam-policy-binding $sa \
    --member="serviceAccount:$DEPLOY_SA" --role=roles/iam.serviceAccountUser
done
```

## 5b. Job queue (Cloud Tasks)

The API queues one Cloud Task per job. Cloud Tasks calls the private worker with an OIDC
token signed as `sealdoc-tasks`, the only account allowed to invoke it. The worker checks
that token too. Payloads carry ids only.

```bash
gcloud tasks queues create sealdoc-ingest --location="$REGION" \
  --max-attempts=3 --min-backoff=10s --max-backoff=120s --max-concurrent-dispatches=4

gcloud iam service-accounts create sealdoc-tasks --display-name="SealdocAI job delivery"
TASKS_SA=sealdoc-tasks@$PROJECT_ID.iam.gserviceaccount.com

# The API may create tasks, and sign them as sealdoc-tasks.
gcloud projects add-iam-policy-binding "$PROJECT_ID" --member="serviceAccount:$API_SA" \
  --role=roles/cloudtasks.enqueuer
gcloud iam service-accounts add-iam-policy-binding "$TASKS_SA" \
  --member="serviceAccount:$API_SA" --role=roles/iam.serviceAccountUser
```

After the first deploy creates the worker service, allow only `sealdoc-tasks` to call it:

```bash
gcloud run services add-iam-policy-binding sealdoc-worker --region="$REGION" \
  --member="serviceAccount:$TASKS_SA" --role=roles/run.invoker
```

## 5c. Nightly purge (Cloud Scheduler)

Deleted documents are hidden at once and erased for good after `PURGE_AFTER_DAYS` (30):
chunks, versions, the original file and the document's wrapped key. Cloud Scheduler calls
the worker's `/jobs/purge` every night, with an OIDC token signed as `sealdoc-tasks`, the
same account the worker already trusts.

```bash
gcloud services enable cloudscheduler.googleapis.com
WORKER_URL=$(gcloud run services describe sealdoc-worker --region="$REGION" --format='value(status.url)')

gcloud scheduler jobs create http sealdoc-purge --location="$REGION" \
  --schedule="17 3 * * *" --time-zone="Etc/UTC" \
  --uri="$WORKER_URL/jobs/purge" --http-method=POST \
  --headers="Content-Type=application/json" --message-body='{}' \
  --oidc-service-account-email="$TASKS_SA" --oidc-token-audience="$WORKER_URL" \
  --attempt-deadline=30m
```

Run it once by hand to check: `gcloud scheduler jobs run sealdoc-purge --location="$REGION"`,
then look for `purge finished` in the worker's logs.

## 6. Workload Identity Federation

Lets the workflow act as `sealdoc-deploy` with a short-lived token, only from this repo.

```bash
gcloud iam workload-identity-pools create github --location=global
gcloud iam workload-identity-pools providers create-oidc sealdoc-repo \
  --location=global --workload-identity-pool=github \
  --issuer-uri=https://token.actions.githubusercontent.com \
  --attribute-mapping="google.subject=assertion.sub,attribute.repository=assertion.repository" \
  --attribute-condition="assertion.repository == '$GH_REPO'"

POOL=$(gcloud iam workload-identity-pools describe github --location=global --format='value(name)')
gcloud iam service-accounts add-iam-policy-binding "$DEPLOY_SA" \
  --role=roles/iam.workloadIdentityUser \
  --member="principalSet://iam.googleapis.com/$POOL/attribute.repository/$GH_REPO"

gcloud iam workload-identity-pools providers describe sealdoc-repo --location=global \
  --workload-identity-pool=github --format='value(name)'   # value for GCP_WIF_PROVIDER
```

## 7. Fixed outbound IP for Atlas

Atlas allows connections only from listed IPs. Send Cloud Run traffic through a VPC and
Cloud NAT with one static address, and list only that address in Atlas.

```bash
gcloud compute networks create sealdoc --subnet-mode=custom
gcloud compute networks subnets create sealdoc-run --network=sealdoc \
  --region="$REGION" --range=10.10.0.0/26
gcloud compute addresses create sealdoc-egress --region="$REGION"
gcloud compute routers create sealdoc-router --network=sealdoc --region="$REGION"
gcloud compute routers nats create sealdoc-nat --router=sealdoc-router --region="$REGION" \
  --nat-custom-subnet-ip-ranges=sealdoc-run --nat-external-ip-pool=sealdoc-egress

gcloud compute addresses describe sealdoc-egress --region="$REGION" --format='value(address)'
```

In Atlas: create a staging cluster in the same cloud and region, add a database user with
read and write on `sealdoc_staging` only, add the address above under Network Access, and
put its `mongodb+srv://` string in the `sealdoc-mongodb-uri` secret.

## 8. GitHub variables

In the repo: Settings, Environments, create `staging` (add yourself as a required
reviewer if you want to approve each deploy), then add these **variables** (none of them
is secret):

| Variable                            | Value                                                                    |
| ----------------------------------- | ------------------------------------------------------------------------ |
| `GCP_PROJECT_ID`                    | your project id                                                          |
| `GCP_REGION`                        | e.g. `asia-south1`                                                       |
| `GCP_ARTIFACT_REPOSITORY`           | `sealdoc`                                                                |
| `GCP_WIF_PROVIDER`                  | output of the last command in step 6                                     |
| `GCP_DEPLOY_SERVICE_ACCOUNT`        | `sealdoc-deploy@<project>.iam.gserviceaccount.com`                       |
| `GCP_API_SERVICE_ACCOUNT`           | `sealdoc-api@<project>.iam.gserviceaccount.com`                          |
| `GCP_WORKER_SERVICE_ACCOUNT`        | `sealdoc-worker@<project>.iam.gserviceaccount.com`                       |
| `GCP_PROJECT_NUMBER`                | `gcloud projects describe "$PROJECT_ID" --format='value(projectNumber)'` |
| `GCP_TASKS_INVOKER_SERVICE_ACCOUNT` | `sealdoc-tasks@<project>.iam.gserviceaccount.com`                        |
| `GCP_NETWORK`                       | `sealdoc`                                                                |
| `GCP_SUBNET`                        | `sealdoc-run`                                                            |
| `STAGING_WEB_ORIGIN`                | `https://staging.example.com`                                            |
| `ANTHROPIC_ENABLED`                 | `true` once the `sealdoc-anthropic-key` secret exists (optional)         |

`GCP_PROJECT_ID` goes in as a repository variable too, since the workflow checks it to
decide whether to run.

## 9. Web app on App Hosting

In the Firebase console: App Hosting, create a backend, connect the GitHub repo, set the
root directory to `apps/web` and the live branch to `main`. Edit
`apps/web/apphosting.yaml` so `NEXT_PUBLIC_API_URL` is the API address from step 2, then
add the custom domain.

## 10. First admin

After the first deploy, sign up on staging, then promote that account from a machine that
can reach Atlas (your IP added to Atlas Network Access for the moment):

```bash
MONGODB_URI='mongodb+srv://...' MONGODB_DB_NAME=sealdoc_staging \
  pnpm --filter @sealdoc/api admin:promote you@example.com
```

Remove your IP from Atlas afterwards.

## Checking a deploy

- `https://api.staging.example.com/ready` answers `{"status":"ready"}`.
- After an upload, the document moves from `queued` to `ready` (or `failed` with a code).
  A stuck `queued` document usually means the `run.invoker` binding above is missing.
- The worker is private: `gcloud run services proxy sealdoc-worker --region "$REGION"`,
  then `curl localhost:8080/ready`.
- Logs: Cloud Run, the service, Logs. Each line is JSON with `severity`, `message` and
  `service`. Request lines hold method, path, status and duration only: no query strings,
  bodies, cookies or document content.
