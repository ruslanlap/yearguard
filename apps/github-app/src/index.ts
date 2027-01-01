import { runMigrations } from './db/migrate.js';
import { createDbPool } from './db/pool.js';
import { createDbRepository } from './db/repository.js';
import { loadEnv } from './env.js';
import { createGitHubAuthFactory } from './github/auth.js';
import { createLogger } from './logger.js';
import { createMetrics } from './metrics.js';
import { createRedisConnection } from './queue/connection.js';
import { createQueues } from './queue/queues.js';
import { startScheduler } from './queue/scheduler.js';
import { startWorkers } from './queue/worker.js';
import { buildServer } from './server/app.js';

async function main(): Promise<void> {
  const env = loadEnv();
  const logger = createLogger(env.LOG_LEVEL);
  const metrics = createMetrics();

  logger.info({ role: env.ROLE }, 'Starting YearGuard GitHub App service');

  const pool = createDbPool(env.DATABASE_URL, env.DATABASE_POOL_MAX);
  const applied = await runMigrations(pool);
  if (applied.length > 0) {
    logger.info({ migrations: applied }, 'Applied database migrations');
  }

  const db = createDbRepository(pool);
  const redis = createRedisConnection(env.REDIS_URL);
  const { installationSyncQueue, repoScanQueue } = createQueues(redis);
  const authFactory = createGitHubAuthFactory(env.GITHUB_APP_ID, env.GITHUB_PRIVATE_KEY);

  const shutdownTasks: (() => Promise<void>)[] = [];

  if (env.ROLE === 'all' || env.ROLE === 'server') {
    const server = await buildServer({
      webhookSecret: env.GITHUB_WEBHOOK_SECRET,
      db,
      redis,
      installationSyncQueue,
      repoScanQueue,
      logger,
      metrics,
      appSlug: env.GITHUB_APP_SLUG,
      adminApiToken: env.ADMIN_API_TOKEN,
      defaultSweepWindowSeconds: env.SWEEP_WINDOW_SECONDS,
      defaultSweepBatchSize: env.SWEEP_BATCH_SIZE,
      defaultDryRun: env.DRY_RUN,
    });

    await server.listen({ port: env.PORT, host: env.HOST });
    logger.info({ port: env.PORT, host: env.HOST }, 'HTTP server listening');
    shutdownTasks.push(() => server.close());
  }

  if (env.ROLE === 'all' || env.ROLE === 'worker') {
    const workers = startWorkers({
      connection: redis,
      db,
      authFactory,
      repoScanQueue,
      logger,
      metrics,
      workerConcurrency: env.WORKER_CONCURRENCY,
      installMaxConcurrentScans: env.INSTALL_MAX_CONCURRENT_SCANS,
      sweepWindowSeconds: env.SWEEP_WINDOW_SECONDS,
      defaultDryRun: env.DRY_RUN,
    });
    logger.info({ concurrency: env.WORKER_CONCURRENCY }, 'BullMQ workers started');
    shutdownTasks.push(() => workers.close());
  }

  if (env.ROLE === 'all' || env.ROLE === 'scheduler') {
    const scheduler = startScheduler({
      db,
      repoScanQueue,
      logger,
      metrics,
      windowSeconds: env.SWEEP_WINDOW_SECONDS,
      batchSize: env.SWEEP_BATCH_SIZE,
      defaultDryRun: env.DRY_RUN,
    });
    logger.info({ windowSeconds: env.SWEEP_WINDOW_SECONDS }, 'Annual sweep scheduler started');
    shutdownTasks.push(async () => {
      scheduler.stop();
    });
  }

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    logger.info({ signal }, 'Graceful shutdown initiated');
    try {
      for (const task of shutdownTasks) {
        await task();
      }
      await installationSyncQueue.close();
      await repoScanQueue.close();
      await redis.quit();
      await pool.end();
      process.exit(0);
    } catch (error) {
      logger.error({ err: error }, 'Error during shutdown');
      process.exit(1);
    }
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((error) => {
  console.error('Fatal startup error:', error);
  process.exit(1);
});
