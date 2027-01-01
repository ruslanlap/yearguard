import { timingSafeEqual } from 'node:crypto';
import type { FastifyPluginAsync } from 'fastify';
import type { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';
import { z } from 'zod';
import type { DbRepository } from '../db/repository.js';
import type { AppMetrics } from '../metrics.js';
import type { RepoScanJobData } from '../queue/queues.js';
import { enqueueAnnualSweep } from '../queue/scheduler.js';

export interface AdminPluginOptions {
  db: DbRepository;
  redis: Pick<Redis, 'ping'>;
  repoScanQueue: Pick<Queue<RepoScanJobData>, 'addBulk'>;
  logger: Logger;
  metrics: AppMetrics;
  appSlug: string;
  adminApiToken?: string;
  defaultSweepWindowSeconds: number;
  defaultSweepBatchSize: number;
  defaultDryRun: boolean;
}

const SweepRequestSchema = z.object({
  targetYear: z.number().int().min(1970).max(2999).optional(),
  windowSeconds: z.number().int().min(0).max(86400 * 7).optional(),
  installationId: z.number().int().positive().optional(),
  dryRun: z.boolean().optional(),
});

function isAuthorizedBearer(header: string | undefined, expectedToken: string): boolean {
  if (!header || !header.startsWith('Bearer ')) {
    return false;
  }
  const provided = header.slice('Bearer '.length);
  if (provided.length !== expectedToken.length) {
    return false;
  }
  return timingSafeEqual(Buffer.from(provided, 'utf8'), Buffer.from(expectedToken, 'utf8'));
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

export const adminPlugin: FastifyPluginAsync<AdminPluginOptions> = async (fastify, opts) => {
  fastify.get('/', async (_req, reply) => {
    const currentYear = new Date().getUTCFullYear();
    let stats = { activeInstallations: 0, activeRepositories: 0, updatedThisYear: 0 };
    try {
      stats = await opts.db.getPublicStats(currentYear);
    } catch {
      // Keep status page available even if DB is warming up.
    }

    const installUrl = `https://github.com/apps/${encodeURIComponent(opts.appSlug)}/installations/new`;
    const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>YearGuard — Automated Copyright Year Updates</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; margin: 0; padding: 48px 24px; background: #0d1117; color: #e6edf3; }
    main { max-width: 720px; margin: 0 auto; }
    h1 { font-size: 2.2rem; margin: 0 0 12px; }
    p { color: #8b949e; line-height: 1.6; }
    .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 16px; margin: 28px 0; }
    .card { background: #161b22; border: 1px solid #30363d; border-radius: 10px; padding: 18px; }
    .num { font-size: 1.8rem; font-weight: 700; color: #58a6ff; }
    .label { font-size: 0.85rem; color: #8b949e; margin-top: 4px; }
    a.btn { display: inline-block; background: #238636; color: #fff; text-decoration: none; padding: 12px 20px; border-radius: 8px; font-weight: 600; }
    a.btn:hover { background: #2ea043; }
  </style>
</head>
<body>
  <main>
    <h1>YearGuard</h1>
    <p>Automatically keeps copyright years up to date across <code>LICENSE</code>, <code>LICENCE</code>, <code>COPYING</code>, <code>NOTICE</code>, and <code>README</code> files for every repository in your GitHub account or organization.</p>
    <div class="cards">
      <div class="card"><div class="num">${stats.activeInstallations}</div><div class="label">Active Installations</div></div>
      <div class="card"><div class="num">${stats.activeRepositories}</div><div class="label">Managed Repositories</div></div>
      <div class="card"><div class="num">${stats.updatedThisYear}</div><div class="label">Updated for ${currentYear}</div></div>
    </div>
    <a class="btn" href="${escapeHtml(installUrl)}">Install on GitHub</a>
  </main>
</body>
</html>`;

    return reply.type('text/html; charset=utf-8').send(html);
  });

  fastify.get('/healthz', async () => ({ status: 'ok' }));

  fastify.get('/readyz', async (_req, reply) => {
    try {
      await opts.db.ping();
      const pong = await opts.redis.ping();
      if (pong !== 'PONG') {
        throw new Error(`Unexpected Redis PING response: ${pong}`);
      }
      return { status: 'ready' };
    } catch (error) {
      opts.logger.warn({ err: error }, 'Readiness check failed');
      return reply.code(503).send({ status: 'not_ready' });
    }
  });

  fastify.get('/metrics', async (_req, reply) => {
    const body = await opts.metrics.registry.metrics();
    return reply.type(opts.metrics.registry.contentType).send(body);
  });

  fastify.post('/admin/sweep', async (req, reply) => {
    if (!opts.adminApiToken) {
      return reply.code(503).send({ error: 'Admin API is disabled (ADMIN_API_TOKEN not configured).' });
    }

    if (!isAuthorizedBearer(req.headers.authorization, opts.adminApiToken)) {
      return reply.code(401).send({ error: 'Unauthorized' });
    }

    const parsed = SweepRequestSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid sweep request payload', issues: parsed.error.issues });
    }

    const result = await enqueueAnnualSweep({
      db: opts.db,
      queue: opts.repoScanQueue,
      targetYear: parsed.data.targetYear ?? new Date().getUTCFullYear(),
      windowSeconds: parsed.data.windowSeconds ?? opts.defaultSweepWindowSeconds,
      batchSize: opts.defaultSweepBatchSize,
      triggeredBy: 'admin_api',
      dryRun: parsed.data.dryRun ?? opts.defaultDryRun,
      installationId: parsed.data.installationId,
      logger: opts.logger,
      metrics: opts.metrics,
    });

    return reply.code(202).send(result);
  });
};
