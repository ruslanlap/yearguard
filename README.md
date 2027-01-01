# YearGuard

[![CI](https://github.com/ruslanlap/yearguard/actions/workflows/ci.yml/badge.svg)](https://github.com/ruslanlap/yearguard/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/ruslanlap/yearguard)](https://github.com/ruslanlap/yearguard/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg)](package.json)

**YearGuard** automatically keeps copyright years up to date across `LICENSE`, `LICENCE`, `COPYING`, `NOTICE`, `README`, and custom files — built to scale from a single repository to tens of thousands of repositories and organizations.

It ships as a monorepo with **two distribution modes** powered by a single deterministic engine (`@yearguard/core`):

1. **GitHub Action (`uses: ruslanlap/yearguard@v1`)** — Zero-infrastructure CI workflow using atomic Git Data API commits.
2. **GitHub App (`apps/github-app`)** — 1-click install on personal accounts or entire organizations with webhook idempotency, annual Jan 1 staggered sweeps, per-installation Redis rate limiting, and horizontal worker scaling.

## Example Pull Request

Here is what a real YearGuard Pull Request looks like (see live merged example: [ruslanlap/orca-uk-language-pack#1](https://github.com/ruslanlap/orca-uk-language-pack/pull/1)):

```diff
--- a/LICENSE
+++ b/LICENSE
@@ -1,6 +1,6 @@
 MIT License

-Copyright (c) 2026 ruslanlap
+Copyright (c) 2026-2027 ruslanlap
```

```diff
--- a/README.md
+++ b/README.md
@@ -91,4 +91,4 @@
 <p align="center">
-Copyright &copy; 2025
+Copyright &copy; 2025-2027
 <a href="https://github.com/ruslanlap"><b>ruslanlap</b></a>
 </p>
```

## Features

- **Smart copyright detection** — Handles `Copyright (c) 2026`, `© 2020–2026`, `2020 - 2026`, `2020, 2022, 2026`, HTML entities (`&copy;`, `&#169;`, `&#xA9;`), and preserves `2020-present`.
- **Safe by default** — Opens **one Pull Request per repo** with an atomic multi-file commit (configurable to `commit` or `auto` with branch-protection fallback).
- **Changelog protection** — The default file list skips `CHANGELOG.md`. In a README, YearGuard skips [recognized history sections](docs/configuration.md#history-sections) and resumes at the next heading of the same or higher level.
- **Conservative matching** — Skips fenced Markdown examples, dates such as `2026-01-01`, template placeholders and common Free Software Foundation license preambles.
- **Ignore directives & holder filters** — Supports `yearguard-ignore-file`, `yearguard-ignore-line`, `yearguard-ignore-next-line`, `holders`, and `excludeHolders`.
- **Org-level defaults** — Put `yearguard.yml` in `<org>/.github` and override per repo in `.github/yearguard.yml`.
- **Built for Jan 1 scale** — Deterministic SHA-256 staggered sweep window (default 6 hours), keyset DB pagination, 1–2 GraphQL API calls per clean repo, Redis per-installation concurrency slots, and automatic cooldown on `403`/`429`.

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

## Quickstart: Multi-Repo Account CLI

Scan all repositories in an account or organization (read-only dry-run by default):

```bash
npm install
npm run build
npm run scan:account -- --owner <your-login> --year 2027
# Open PRs safely with sequential rate-limit protection:
npm run scan:account -- --owner <your-login> --year 2027 --apply --concurrency 1 --delay-ms 1500
```

## Quickstart: Self-Host the GitHub App

1. Register the GitHub App using the 1-click manifest wizard (writes `.env` with mode `0600`):
   ```bash
   npm ci
   npm run build
   npm run setup:app -- --webhook-url "https://<your-domain>/webhooks/github"
   ```
2. Start the horizontally scalable stack via Docker Compose (or deploy with [render.yaml](render.yaml) / [fly.toml](fly.toml)):
   ```bash
   docker compose up -d --build
   # Scale background workers horizontally during Jan 1 sweeps:
   docker compose up -d --scale worker=4
   ```

## Development

```bash
npm install
npm run build
npm run typecheck
npm test
```

## Documentation

- [Architecture & Scaling](docs/architecture.md)
- [Configuration Reference](docs/configuration.md)
- [Deployment & Marketplace Guide](docs/deployment.md)
- [Privacy Policy](docs/privacy.md)
- [Terms of Service](docs/terms.md)

## Monorepo Layout

| Path | Package | Purpose |
| :--- | :--- | :--- |
| `packages/core` | `@yearguard/core` | Pure copyright parser, config merger, glob matcher, formatters |
| `apps/github-app` | `@yearguard/github-app` | Fastify webhook server, BullMQ workers, scheduler, Postgres + Redis, CLIs |
| `apps/github-action` | `@yearguard/github-action` | Bundled Node 20 GitHub Action (`dist/index.cjs`) |

## License

[MIT](LICENSE)
