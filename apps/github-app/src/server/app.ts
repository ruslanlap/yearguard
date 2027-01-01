import Fastify, { type FastifyInstance } from 'fastify';
import type { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';
import type { DbRepository } from '../db/repository.js';
import type { AppMetrics } from '../metrics.js';
import type { InstallationSyncJobData, RepoScanJobData } from '../queue/queues.js';
import { adminPlugin } from './admin.js';
import { webhookPlugin } from './webhook.js';

export interface BuildServerDeps {
  webhookSecret: string;
  db: DbRepository;
  redis: Pick<Redis, 'ping'>;
  installationSyncQueue: Pick<Queue<InstallationSyncJobData>, 'add' | 'addBulk'>;
  repoScanQueue: Pick<Queue<RepoScanJobData>, 'add' | 'addBulk'>;
  logger: Logger;
  metrics: AppMetrics;
  appSlug: string;
  adminApiToken?: string;
  defaultSweepWindowSeconds: number;
  defaultSweepBatchSize: number;
  defaultDryRun: boolean;
}

export async function buildServer(deps: BuildServerDeps): Promise<FastifyInstance> {
  const fastify = Fastify({
    logger: false,
    trustProxy: true,
    bodyLimit: 10 * 1024 * 1024, // 10 MB GitHub webhook limit
  });

  fastify.setErrorHandler((error, req, reply) => {
    deps.logger.error({ err: error, method: req.method, url: req.url }, 'Unhandled HTTP error');
    const statusCode =
      typeof error === 'object' && error !== null && 'statusCode' in error
        ? Number((error as { statusCode?: number }).statusCode) || 500
        : 500;
    const message = error instanceof Error ? error.message : String(error);
    return reply.code(statusCode).send({ error: statusCode >= 500 ? 'Internal Server Error' : message });
  });

  await fastify.register(adminPlugin, {
    db: deps.db,
    redis: deps.redis,
    repoScanQueue: deps.repoScanQueue,
    logger: deps.logger,
    metrics: deps.metrics,
    appSlug: deps.appSlug,
    adminApiToken: deps.adminApiToken,
    defaultSweepWindowSeconds: deps.defaultSweepWindowSeconds,
    defaultSweepBatchSize: deps.defaultSweepBatchSize,
    defaultDryRun: deps.defaultDryRun,
  });

  await fastify.register(webhookPlugin, {
    webhookSecret: deps.webhookSecret,
    db: deps.db,
    installationSyncQueue: deps.installationSyncQueue,
    repoScanQueue: deps.repoScanQueue,
    logger: deps.logger,
    metrics: deps.metrics,
    defaultDryRun: deps.defaultDryRun,
  });

  return fastify;
}
