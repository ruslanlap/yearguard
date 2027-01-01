import type { Queue } from 'bullmq';
import type { Logger } from 'pino';
import type { DbRepository } from '../db/repository.js';
import { computeStaggerDelayMs } from '../github/rate-limit.js';
import type { AppMetrics } from '../metrics.js';
import { buildScanJobId, type RepoScanJobData } from './queues.js';

export interface EnqueueSweepOptions {
  db: DbRepository;
  queue: Pick<Queue<RepoScanJobData>, 'addBulk'>;
  targetYear: number;
  windowSeconds: number;
  batchSize: number;
  triggeredBy: string;
  dryRun?: boolean;
  installationId?: number;
  logger?: Logger;
  metrics?: AppMetrics;
}

export interface EnqueueSweepResult {
  sweepRunId: number;
  targetYear: number;
  enqueuedRepos: number;
  batches: number;
}

export async function enqueueAnnualSweep(
  options: EnqueueSweepOptions,
): Promise<EnqueueSweepResult> {
  const sweepRunId = await options.db.createSweepRun(options.targetYear, options.triggeredBy);
  let afterRepoId = 0;
  let enqueuedRepos = 0;
  let batches = 0;

  try {
    while (true) {
      const repos = await options.db.fetchSweepBatch(
        options.targetYear,
        afterRepoId,
        options.batchSize,
        options.installationId,
      );

      if (repos.length === 0) {
        break;
      }

      const jobs = repos.map((repo) => ({
        name: 'scan-repo',
        data: {
          installationId: repo.installationId,
          repoId: repo.id,
          owner: repo.owner,
          name: repo.name,
          targetYear: options.targetYear,
          isArchived: repo.isArchived,
          dryRun: options.dryRun ?? false,
          triggeredBy: options.triggeredBy,
        } satisfies RepoScanJobData,
        opts: {
          jobId: buildScanJobId(repo.id, options.targetYear),
          delay: computeStaggerDelayMs(
            repo.installationId,
            repo.id,
            options.targetYear,
            options.windowSeconds,
          ),
        },
      }));

      await options.queue.addBulk(jobs);

      enqueuedRepos += repos.length;
      batches += 1;
      afterRepoId = repos[repos.length - 1]!.id;

      if (repos.length < options.batchSize) {
        break;
      }
    }

    await options.db.finishSweepRun(sweepRunId, 'completed', enqueuedRepos);
    options.metrics?.sweepRunsTotal.inc({ status: 'completed' });
    options.logger?.info(
      { sweepRunId, targetYear: options.targetYear, enqueuedRepos, batches },
      'Annual sweep enqueued',
    );

    return { sweepRunId, targetYear: options.targetYear, enqueuedRepos, batches };
  } catch (error) {
    await options.db.finishSweepRun(sweepRunId, 'failed', enqueuedRepos);
    options.metrics?.sweepRunsTotal.inc({ status: 'failed' });
    throw error;
  }
}

export interface StartSchedulerDeps {
  db: DbRepository;
  repoScanQueue: Queue<RepoScanJobData>;
  logger: Logger;
  metrics: AppMetrics;
  windowSeconds: number;
  batchSize: number;
  defaultDryRun: boolean;
  intervalMs?: number;
}

export function startScheduler(deps: StartSchedulerDeps): { stop: () => void } {
  const intervalMs = deps.intervalMs ?? 60 * 60 * 1000; // Hourly sweep check
  let running = false;

  const tick = async () => {
    if (running) {
      return;
    }
    running = true;
    try {
      const targetYear = new Date().getUTCFullYear();
      await enqueueAnnualSweep({
        db: deps.db,
        queue: deps.repoScanQueue,
        targetYear,
        windowSeconds: deps.windowSeconds,
        batchSize: deps.batchSize,
        triggeredBy: 'scheduler',
        dryRun: deps.defaultDryRun,
        logger: deps.logger,
        metrics: deps.metrics,
      });

      const pruned = await deps.db.pruneOldDeliveries(7);
      if (pruned > 0) {
        deps.logger.info({ pruned }, 'Pruned old webhook deliveries');
      }
    } catch (error) {
      deps.logger.error({ err: error }, 'Scheduled sweep failed');
    } finally {
      running = false;
    }
  };

  void tick();
  const handle = setInterval(() => {
    void tick();
  }, intervalMs);
  handle.unref?.();

  return {
    stop() {
      clearInterval(handle);
    },
  };
}
