# Deployment & GitHub Marketplace Guide

## 1. Register the GitHub App (1-Click Manifest Wizard)

GitHub requires a one-time browser confirmation to create a GitHub App and issue its private key. YearGuard includes an automated manifest wizard that handles conversion and writes `.env` safely (`0600` permissions) without printing secrets:

```bash
npm run build
npm run setup:app -- --webhook-url https://<your-domain>/webhooks/github
```

Open the printed local URL (`http://127.0.0.1:3456`), click **Create GitHub App on GitHub**, confirm on GitHub, and the wizard automatically saves `GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_WEBHOOK_SECRET`, and `GITHUB_PRIVATE_KEY_BASE64` into `.env`.

Alternatively, register manually using [apps/github-app/app-manifest.json](../apps/github-app/app-manifest.json):
- **Repository permissions:** `Contents: Read & write`, `Pull requests: Read & write`, `Metadata: Read-only`
- **Events:** `installation`, `installation_repositories`, `repository`, `push`, `marketplace_purchase`
- **Webhook URL:** `https://<your-domain>/webhooks/github`

## 2. Environment Setup

Copy `.env.example` to `.env` (or let `npm run setup:app` generate it). For single-line hosting platforms (Fly.io, Render, Railway, Kubernetes Secrets), use `GITHUB_PRIVATE_KEY_BASE64` or keep `\n` escapes in `GITHUB_PRIVATE_KEY`.

Database migrations run automatically on startup from `apps/github-app/dist/db/migrations/*.sql`.

## 3. Deploy Options

### Option A: Docker Compose (VPS / Self-hosted)

```bash
docker compose up -d --build
docker compose up -d --scale worker=4
```

### Option B: Render Blueprint

Push the repo and import [render.yaml](../render.yaml) in the Render dashboard. It provisions:
- `yearguard-db` (PostgreSQL)
- `yearguard-redis` (Key Value / Redis)
- `yearguard-server` (web service with `/healthz`)
- `yearguard-worker` (horizontally scalable worker)
- `yearguard-scheduler` (annual staggered sweep coordinator)

Set `GITHUB_APP_ID`, `GITHUB_PRIVATE_KEY_BASE64`, and `GITHUB_WEBHOOK_SECRET` from your `.env` in Render.

### Option C: Fly.io

Use [fly.toml](../fly.toml):

```bash
fly launch --copy-config --no-deploy
fly secrets set DATABASE_URL=... REDIS_URL=... GITHUB_APP_ID=... GITHUB_PRIVATE_KEY_BASE64=... GITHUB_WEBHOOK_SECRET=... ADMIN_API_TOKEN=...
fly deploy
fly scale count server=2 worker=4 scheduler=1
```

## 4. Health & Observability

- `GET /healthz` — liveness probe
- `GET /readyz` — checks PostgreSQL (`SELECT 1`) and Redis (`PING`)
- `GET /metrics` — Prometheus scrape endpoint

Recommended alerts:
- High failure rate: `rate(yearguard_repo_scans_total{status="failed"}[15m]) > 0.05`
- Sustained rate-limiting: `increase(yearguard_rate_limit_delays_total{reason="github_limit"}[10m]) > 50`
- Webhook signature errors: `increase(yearguard_webhooks_total{outcome="invalid_signature"}[5m]) > 5`

## 5. Manual Sweep Trigger

When `ADMIN_API_TOKEN` is set, trigger an on-demand or staging sweep:

```bash
curl -X POST https://<your-domain>/admin/sweep \
  -H "Authorization: Bearer $ADMIN_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"targetYear": 2027, "windowSeconds": 3600, "dryRun": true}'
```

## 6. Publishing on GitHub Marketplace

1. Verify your domain and add branding/description in GitHub App settings.
2. Configure pricing plans (Free / Pro / Enterprise) — YearGuard automatically tracks `marketplace_purchase` events in `installations.plan_tier`.
3. For the Action (`uses: ruslanlap/yearguard@v1`), keep `apps/github-action/dist/index.cjs` freshly built and committed on release tags (`v1.0.0`, `v1`).
