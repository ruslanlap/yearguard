# YearGuard

**YearGuard** automatically keeps copyright years up to date across `LICENSE`, `LICENCE`, `COPYING`, `NOTICE`, `README`, and custom files — built to scale from a single repository to tens of thousands of repositories and organizations.

It ships as a monorepo with **two distribution modes** powered by a single deterministic engine (`@yearguard/core`):

1. **GitHub App (`apps/github-app`)** — 1-click install on personal accounts or entire organizations. Handles webhooks, annual Jan 1 sweeps, per-installation rate limiting, and horizontal worker scaling.
2. **GitHub Action (`apps/github-action` + root `action.yml`)** — Zero-infrastructure CI workflow using the exact same matching engine and atomic Git Data API commits.

## Features

- **Smart copyright detection** — Handles `Copyright (c) 2026`, `© 2020–2026`, `2020 - 2026`, `2020, 2022, 2026`, HTML entities (`&copy;`, `&#169;`, `&#xA9;`), and preserves `2020-present`.
- **Safe by default** — Opens **one Pull Request per repo** with an atomic multi-file commit (configurable to `commit` or `auto` with branch-protection fallback).
- **Zero false positives** — Skips Markdown fenced code blocks, ISO dates (`2026-01-01`), Apache template placeholders (`[yyyy]`), FSF GPL/LGPL/AGPL preamble lines (`Free Software Foundation, Inc.`), and prose like `Option (c) 2026`.
- **Ignore directives** — Supports `yearguard-ignore-file`, `yearguard-ignore-line`, and `yearguard-ignore-next-line`.
- **Org-level defaults** — Put `yearguard.yml` in your org's `.github` repository and override per repo in `.github/yearguard.yml`.
- **Built for Jan 1 scale** — Deterministic staggered sweep window (default 6 hours), keyset DB pagination, 1–2 GraphQL API calls per clean repo, Redis per-installation concurrency slots, and automatic cooldown on `403`/`429`.

## Quickstart: GitHub Action

Create `.github/workflows/yearguard.yml`:

```yaml
name: YearGuard Annual Copyright Update

on:
  schedule:
    - cron: '15 2 1 1 *'
  workflow_dispatch:

permissions:
  contents: write
  pull-requests: write

jobs:
  update-year:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: ruslanlap/yearguard@v1
        with:
          mode: pr
          year-format: range
```

## Quickstart: Self-Host the GitHub App

1. Copy `.env.example` to `.env` and fill in `GITHUB_APP_ID`, `GITHUB_PRIVATE_KEY` (or `GITHUB_PRIVATE_KEY_BASE64`), and `GITHUB_WEBHOOK_SECRET` (see [apps/github-app/app-manifest.json](apps/github-app/app-manifest.json)).
2. Start the full horizontally scalable stack:

```bash
docker compose up -d --build
# Scale background workers horizontally when handling large Jan 1 sweeps:
docker compose up -d --scale worker=4
```

## Development

```bash
npm install
npm run typecheck
npm run build
npm test
```

## Documentation

- [Architecture & Scaling](docs/architecture.md)
- [Configuration Reference](docs/configuration.md)
- [Deployment & Marketplace Guide](docs/deployment.md)

## Monorepo Layout

| Path | Package | Purpose |
| :--- | :--- | :--- |
| `packages/core` | `@yearguard/core` | Pure copyright parser, config merger, glob matcher, formatters |
| `apps/github-app` | `@yearguard/github-app` | Fastify webhook server, BullMQ workers, scheduler, Postgres + Redis |
| `apps/github-action` | `@yearguard/github-action` | Bundled Node 20 GitHub Action (`dist/index.cjs`) |
