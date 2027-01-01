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
    footer { margin-top: 40px; padding-top: 20px; border-top: 1px solid #30363d; font-size: 0.9rem; color: #8b949e; display: flex; gap: 18px; flex-wrap: wrap; }
    footer a { color: #58a6ff; text-decoration: none; }
    footer a:hover { text-decoration: underline; }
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
    <footer>
      <a href="/privacy">Privacy Policy</a>
      <a href="/terms">Terms of Service</a>
      <a href="https://github.com/ruslanlap/yearguard">GitHub Repository</a>
    </footer>
  </main>
</body>
</html>`;

    return reply.type('text/html; charset=utf-8').send(html);
  });

  fastify.get('/privacy', async (_req, reply) => {
    const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Privacy Policy — YearGuard</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; margin: 0; padding: 48px 24px; background: #0d1117; color: #e6edf3; }
    main { max-width: 720px; margin: 0 auto; line-height: 1.65; }
    h1 { font-size: 2rem; margin: 0 0 8px; }
    h2 { font-size: 1.25rem; margin-top: 28px; }
    p, li { color: #c9d1d9; }
    code { background: #161b22; padding: 2px 6px; border-radius: 4px; color: #79c0ff; }
    a { color: #58a6ff; text-decoration: none; }
    a:hover { text-decoration: underline; }
    .meta { color: #8b949e; font-size: 0.9rem; margin-bottom: 24px; }
  </style>
</head>
<body>
  <main>
    <h1>Privacy Policy</h1>
    <p class="meta">YearGuard · Last updated: 2027-01-02</p>
    <p>YearGuard is an open-source GitHub App and GitHub Action hosted at <a href="https://github.com/ruslanlap/yearguard">github.com/ruslanlap/yearguard</a>.</p>
    <h2>Data We Collect</h2>
    <ul>
      <li><strong>Installation metadata:</strong> installation ID, account ID, login, account type, repository selection, plan tier, and status timestamps.</li>
      <li><strong>Repository metadata:</strong> repository ID, owner, name, default branch, visibility/fork/archived flags, last checked/updated year, scan status, and PR number/URL.</li>
      <li><strong>Webhook delivery IDs:</strong> stored for idempotency and automatically pruned after 7 days.</li>
    </ul>
    <h2>Data We Do Not Store</h2>
    <p>Source code and file contents are processed strictly in memory to compute copyright diffs and are <strong>never</strong> persisted to disk, stored in our database, or shared with third-party AI or analytics services.</p>
    <h2>Minimal Permissions</h2>
    <p>YearGuard requests only <code>contents: write</code>, <code>pull_requests: write</code>, and <code>metadata: read</code>.</p>
    <h2>Retention &amp; Deletion</h2>
    <p>Uninstalling the App immediately marks the installation uninstalled and deactivates all associated repository records. To request permanent deletion, open an issue at <a href="https://github.com/ruslanlap/yearguard/issues">github.com/ruslanlap/yearguard/issues</a>.</p>
    <p style="margin-top:32px;"><a href="/">← Back to YearGuard</a> · <a href="/terms">Terms of Service</a></p>
  </main>
</body>
</html>`;
    return reply.type('text/html; charset=utf-8').send(html);
  });

  fastify.get('/terms', async (_req, reply) => {
    const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Terms of Service — YearGuard</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; margin: 0; padding: 48px 24px; background: #0d1117; color: #e6edf3; }
    main { max-width: 720px; margin: 0 auto; line-height: 1.65; }
    h1 { font-size: 2rem; margin: 0 0 8px; }
    h2 { font-size: 1.25rem; margin-top: 28px; }
    p, li { color: #c9d1d9; }
    code { background: #161b22; padding: 2px 6px; border-radius: 4px; color: #79c0ff; }
    a { color: #58a6ff; text-decoration: none; }
    a:hover { text-decoration: underline; }
    .meta { color: #8b949e; font-size: 0.9rem; margin-bottom: 24px; }
  </style>
</head>
<body>
  <main>
    <h1>Terms of Service</h1>
    <p class="meta">YearGuard · Last updated: 2027-01-02</p>
    <p>By installing the YearGuard GitHub App or using the YearGuard GitHub Action, you agree to these terms.</p>
    <h2>License &amp; Availability</h2>
    <p>YearGuard is MIT-licensed open-source software provided <strong>"as is"</strong> without warranty of any kind.</p>
    <h2>User Responsibility</h2>
    <ul>
      <li>Review Pull Requests or commits generated by YearGuard before merging, especially for third-party or dual-licensed files.</li>
      <li>Ensure you have authorization to install YearGuard on the selected repositories and organizations.</li>
      <li>Use <code>.github/yearguard.yml</code> (<code>mode</code>, <code>holders</code>, <code>excludeHolders</code>, ignore directives) to customize behavior.</li>
    </ul>
    <h2>Acceptable Use</h2>
    <p>Do not misuse the hosted service to abuse GitHub API limits, disrupt availability, or attempt unauthorized access.</p>
    <h2>GitHub Marketplace Plans</h2>
    <p>Paid subscriptions purchased through GitHub Marketplace follow GitHub's Marketplace Terms of Service for billing, renewals, and cancellations.</p>
    <p>Contact: <a href="https://github.com/ruslanlap/yearguard/issues">github.com/ruslanlap/yearguard/issues</a>.</p>
    <p style="margin-top:32px;"><a href="/">← Back to YearGuard</a> · <a href="/privacy">Privacy Policy</a></p>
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
