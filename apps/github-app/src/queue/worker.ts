import { DelayedError, Worker, type Job, type Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';
import type { DbRepository, RepositoryRecordInput } from '../db/repository.js';
import type { GitHubAuthFactory } from '../github/auth.js';
import {
  InstallationRateGuard,
  computeStaggerDelayMs,
  parseRateLimitDelayMs,
} from '../github/rate-limit.js';
import {
  createOctokitRepoClient,
  createRedisOrgConfigCache,
  scanAndUpdateRepository,
} from '../github/scanner.js';
import type { AppMetrics } from '../metrics.js';
import {
  INSTALLATION_SYNC_QUEUE,
  REPO_SCAN_QUEUE,
  buildScanJobId,
  type InstallationSyncJobData,
  type RepoScanJobData,
} from './queues.js';

export interface StartWorkersDeps {
  connection: Redis;
  db: DbRepository;
  authFactory: GitHubAuthFactory;
  repoScanQueue: Queue<RepoScanJobData>;
  logger: Logger;
  metrics: AppMetrics;
  workerConcurrency: number;
  installMaxConcurrentScans: number;
  sweepWindowSeconds: number;
  defaultDryRun: boolean;
}

const SLOT_BUSY_DELAY_MIN_MS = 2_000;
const SLOT_BUSY_DELAY_JITTER_MS = 3_000;

export function startWorkers(deps: StartWorkersDeps): {
  syncWorker: Worker<InstallationSyncJobData>;
  scanWorker: Worker<RepoScanJobData>;
  close: () => Promise<void>;
} {
  const rateGuard = new InstallationRateGuard(deps.connection);
  const orgConfigCache = createRedisOrgConfigCache(deps.connection);

  const syncWorker = new Worker<InstallationSyncJobData>(
    INSTALLATION_SYNC_QUEUE,
    async (job: Job<InstallationSyncJobData>, token?: string) => {
      const { installationId, triggeredBy } = job.data;
      const targetYear = job.data.targetYear ?? new Date().getUTCFullYear();

      const cooldownMs = await rateGuard.checkCooldown(installationId);
      if (cooldownMs > 0) {
        deps.metrics.rateLimitDelaysTotal.inc({ reason: 'cooldown' });
        await job.moveToDelayed(Date.now() + cooldownMs, token);
        throw new DelayedError();
      }

      try {
        const { octokit } = await deps.authFactory.getInstallationClients(installationId);
        const allRepos: RepositoryRecordInput[] = [];
        let page = 1;

        while (true) {
          const response = await octokit.apps.listReposAccessibleToInstallation({
            per_page: 100,
            page,
          });
          const batch = response.data.repositories ?? [];
          if (batch.length === 0) {
            break;
          }

          for (const repo of batch) {
            allRepos.push({
              id: repo.id,
              installationId,
              owner: repo.owner.login,
              name: repo.name,
              fullName: repo.full_name,
              defaultBranch: repo.default_branch ?? 'main',
              isPrivate: repo.private,
              isFork: repo.fork,
              isArchived: repo.archived ?? false,
            });
          }

          if (batch.length < 100) {
            break;
          }
          page += 1;
        }

        const chunkSize = 250;
        for (let i = 0; i < allRepos.length; i += chunkSize) {
          await deps.db.upsertRepositories(allRepos.slice(i, i + chunkSize));
        }

        await deps.db.deactivateMissingRepositories(
          installationId,
          allRepos.map((r) => r.id),
        );

        const eligible = allRepos.filter((r) => !r.isArchived);
        if (eligible.length > 0) {
          const bulkJobs = eligible.map((repo) => ({
            name: 'scan-repo',
            data: {
              installationId,
              repoId: repo.id,
              owner: repo.owner,
              name: repo.name,
              targetYear,
              isArchived: repo.isArchived,
              dryRun: deps.defaultDryRun,
              triggeredBy,
            } satisfies RepoScanJobData,
            opts: {
              jobId: buildScanJobId(repo.id, targetYear),
              delay: computeStaggerDelayMs(
                installationId,
                repo.id,
                targetYear,
                Math.min(deps.sweepWindowSeconds, 1800),
              ),
            },
          }));

          for (let i = 0; i < bulkJobs.length; i += 500) {
            await deps.repoScanQueue.addBulk(bulkJobs.slice(i, i + 500));
          }
        }

        deps.logger.info(
          { installationId, syncedRepos: allRepos.length, enqueuedScans: eligible.length },
          'Installation repository sync completed',
        );
      } catch (error) {
        const delayMs = parseRateLimitDelayMs(error);
        if (delayMs !== null) {
          await rateGuard.setCooldown(installationId, delayMs);
          deps.metrics.rateLimitDelaysTotal.inc({ reason: 'github_limit' });
          await job.moveToDelayed(Date.now() + delayMs, token);
          throw new DelayedError();
        }
        throw error;
      }
    },
    {
      connection: deps.connection,
      concurrency: Math.max(2, Math.floor(deps.workerConcurrency / 2)),
    },
  );

  const scanWorker = new Worker<RepoScanJobData>(
    REPO_SCAN_QUEUE,
    async (job: Job<RepoScanJobData>, token?: string) => {
      const { installationId, repoId, owner, name, targetYear, isArchived, dryRun } = job.data;

      const cooldownMs = await rateGuard.checkCooldown(installationId);
      if (cooldownMs > 0) {
        deps.metrics.rateLimitDelaysTotal.inc({ reason: 'cooldown' });
        await job.moveToDelayed(Date.now() + cooldownMs, token);
        throw new DelayedError();
      }

      const slotToken = await rateGuard.acquireSlot(
        installationId,
        deps.installMaxConcurrentScans,
      );
      if (!slotToken) {
        const waitMs =
          SLOT_BUSY_DELAY_MIN_MS + Math.floor(Math.random() * SLOT_BUSY_DELAY_JITTER_MS);
        deps.metrics.rateLimitDelaysTotal.inc({ reason: 'concurrency_slot' });
        await job.moveToDelayed(Date.now() + waitMs, token);
        throw new DelayedError();
      }

      const endTimer = deps.metrics.repoScanDurationSeconds.startTimer();
      try {
        const clients = await deps.authFactory.getInstallationClients(installationId);
        const repoClient = createOctokitRepoClient(clients);

        const outcome = await scanAndUpdateRepository({
          owner,
          name,
          targetYear,
          isArchived,
          dryRun: dryRun ?? deps.defaultDryRun,
          client: repoClient,
          orgConfigCache,
        });

        await deps.db.recordRepoScanResult({
          repoId,
          targetYear: outcome.targetYear,
          status: outcome.status,
          updatedYear:
            outcome.status === 'committed' || outcome.status === 'pr_opened'
              ? outcome.targetYear
              : undefined,
          prNumber: outcome.prNumber,
          prUrl: outcome.prUrl,
        });

        deps.metrics.repoScansTotal.inc({ status: outcome.status });
        deps.logger.info(
          {
            installationId,
            repoId,
            repo: `${owner}/${name}`,
            targetYear: outcome.targetYear,
            status: outcome.status,
            filesChecked: outcome.filesChecked,
            filesChanged: outcome.filesChanged,
            prNumber: outcome.prNumber,
          },
          'Repository scan completed',
        );
      } catch (error) {
        const delayMs = parseRateLimitDelayMs(error);
        if (delayMs !== null) {
          await rateGuard.setCooldown(installationId, delayMs);
          deps.metrics.rateLimitDelaysTotal.inc({ reason: 'github_limit' });
          deps.logger.warn(
            { installationId, repo: `${owner}/${name}`, delayMs },
            'Rate-limited by GitHub; delaying job',
          );
          await job.moveToDelayed(Date.now() + delayMs, token);
          throw new DelayedError();
        }

        const message = error instanceof Error ? error.message : String(error);
        deps.metrics.repoScansTotal.inc({ status: 'failed' });
        await deps.db.recordRepoScanResult({
          repoId,
          targetYear,
          status: 'failed',
          error: message.slice(0, 1000),
        });
        throw error;
      } finally {
        endTimer();
        await rateGuard.releaseSlot(installationId, slotToken);
      }
    },
    {
      connection: deps.connection,
      concurrency: deps.workerConcurrency,
    },
  );

  syncWorker.on('failed', (job, err) => {
    deps.logger.error({ jobId: job?.id, err }, 'Installation sync job failed');
  });

  scanWorker.on('failed', (job, err) => {
    deps.logger.error({ jobId: job?.id, err }, 'Repository scan job failed');
  });

  return {
    syncWorker,
    scanWorker,
    async close() {
      await Promise.all([syncWorker.close(), scanWorker.close()]);
    },
  };
}
