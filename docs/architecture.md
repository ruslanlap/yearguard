# Architecture & High-Scale Design

YearGuard is designed to handle the **January 1st thundering herd** cleanly when thousands of organizations and tens of thousands of repositories cross into a new calendar year simultaneously.

```mermaid
flowchart LR
  GH["GitHub Webhooks / API"] -->|"POST /webhooks/github"| SRV["server (Fastify xN)"]
  SRV -->|"Idempotency + Repo State"| PG[("PostgreSQL 16")]
  SRV -->|"Enqueue jobs"| RD[("Redis 7 / BullMQ")]
  SCH["scheduler (keyset sweep)"] -->|"Paginate eligible repos"| PG
  SCH -->|"Staggered bulk enqueue"| RD
  RD --> WK["worker (xN replicas)"]
  WK -->|"Cooldown + Concurrency Slots"| RD
  WK -->|"Batched GraphQL + Git Data API"| GH
  WK -->|"Scan results & PR refs"| PG
```

## Key Scale Optimizations

### 1. API Call Budget per Repository
- **Clean repository with root-only files (95%+ of repos):**
  1. Single GraphQL bootstrap query fetches `isArchived`, `isFork`, default branch ref, root tree entries, `.github/yearguard.yml` / `.yearguard.yml`, and (on cache miss) org `.github/yearguard.yml`.
  2. Single batched GraphQL query fetches candidate blobs (up to 25 per query).
  - Total: **2 GraphQL calls, 0 REST writes**.
- **Repository with no matching files:** **1 GraphQL call**.
- **Repository needing updates:** Atomic single commit via Git Data API (`createBlob` + `createTree` + `createCommit`) plus a single branch update or PR creation.

### 2. Jan 1 Thundering Herd Mitigation
- The scheduler never scans everything at `00:00:00 UTC`.
- `enqueueAnnualSweep` fetches eligible repositories via **keyset pagination** (`WHERE id > $after ORDER BY id ASC LIMIT $batch`) and assigns each job a deterministic SHA-256 delay distributed uniformly across `SWEEP_WINDOW_SECONDS` (default **6 hours**).
- Deterministic `jobId` (`scan:<repoId>:<year>`) guarantees duplicate sweep ticks or retries never enqueue duplicate work.

### 3. Per-Installation Fairness & Rate-Limit Recovery
- Redis Lua concurrency slots (`INSTALL_MAX_CONCURRENT_SCANS`, default `2`) prevent one giant org with 2,000 repositories from starving other users or tripping GitHub secondary rate limits.
- When GitHub returns `403` / `429`, `parseRateLimitDelayMs` reads `Retry-After` or `x-ratelimit-reset`, sets a per-installation cooldown key in Redis, and requeues the job via BullMQ `DelayedError` **without burning retry attempts**.

### 4. Org Config Caching
- Org-level `.github/yearguard.yml` is cached in Redis for 15 minutes (`yg:orgcfg:<owner>`), including negative caching for missing configs, so orgs with hundreds of repositories avoid redundant queries.

### 5. Role-Based Horizontal Scaling
Run the same container image with different `ROLE` values:
- `ROLE=server`: Stateless webhook ingestion, `/healthz`, `/readyz`, `/metrics`, `/admin/sweep`
- `ROLE=worker`: Horizontally scalable BullMQ workers (`--scale worker=N`)
- `ROLE=scheduler`: Periodic sweep coordinator (run 1 replica)
- `ROLE=all`: Combined single-process mode for small deployments
