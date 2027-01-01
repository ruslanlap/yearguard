import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { DbRepository } from '../db/repository.js';
import { createLogger } from '../logger.js';
import { createMetrics } from '../metrics.js';
import { buildServer } from '../server/app.js';

function sign(body: string, secret: string): string {
  return `sha256=${createHmac('sha256', secret).update(body, 'utf8').digest('hex')}`;
}

function createMocks() {
  const seenDeliveries = new Set<string>();
  const db: DbRepository = {
    ping: vi.fn().mockResolvedValue(true),
    upsertInstallation: vi.fn().mockResolvedValue(undefined),
    markInstallationSuspended: vi.fn().mockResolvedValue(undefined),
    markInstallationDeleted: vi.fn().mockResolvedValue(undefined),
    updateInstallationPlan: vi.fn().mockResolvedValue(undefined),
    upsertRepositories: vi.fn().mockResolvedValue(undefined),
    deactivateRepositories: vi.fn().mockResolvedValue(undefined),
    deactivateMissingRepositories: vi.fn().mockResolvedValue(undefined),
    updateRepositoryMetadata: vi.fn().mockResolvedValue(undefined),
    getRepositoryById: vi.fn().mockResolvedValue(null),
    recordRepoScanResult: vi.fn().mockResolvedValue(undefined),
    fetchSweepBatch: vi.fn().mockResolvedValue([]),
    createSweepRun: vi.fn().mockResolvedValue(42),
    finishSweepRun: vi.fn().mockResolvedValue(undefined),
    recordWebhookDelivery: vi.fn(async (id: string) => {
      if (seenDeliveries.has(id)) {
        return false;
      }
      seenDeliveries.add(id);
      return true;
    }),
    pruneOldDeliveries: vi.fn().mockResolvedValue(0),
    getPublicStats: vi.fn().mockResolvedValue({
      activeInstallations: 10,
      activeRepositories: 250,
      updatedThisYear: 180,
    }),
  };

  const installationSyncQueue = {
    add: vi.fn().mockResolvedValue({ id: '1' }),
    addBulk: vi.fn().mockResolvedValue([]),
  };
  const repoScanQueue = {
    add: vi.fn().mockResolvedValue({ id: '1' }),
    addBulk: vi.fn().mockResolvedValue([]),
  };
  const redis = {
    ping: vi.fn().mockResolvedValue('PONG'),
  };

  return { db, installationSyncQueue, repoScanQueue, redis };
}

describe('HTTP server and webhooks', () => {
  const secret = 'test-webhook-secret';
  const adminToken = 'super-secret-admin-token';

  async function setup() {
    const mocks = createMocks();
    const app = await buildServer({
      webhookSecret: secret,
      db: mocks.db,
      redis: mocks.redis,
      installationSyncQueue: mocks.installationSyncQueue,
      repoScanQueue: mocks.repoScanQueue,
      logger: createLogger('silent'),
      metrics: createMetrics(),
      appSlug: 'yearguard',
      adminApiToken: adminToken,
      defaultSweepWindowSeconds: 3600,
      defaultSweepBatchSize: 100,
      defaultDryRun: false,
    });
    return { app, ...mocks };
  }

  it('rejects missing or invalid HMAC signatures', async () => {
    const { app } = await setup();
    const res = await app.inject({
      method: 'POST',
      url: '/webhooks/github',
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'installation',
        'x-hub-signature-256': 'sha256=badsignature',
      },
      payload: JSON.stringify({ action: 'created' }),
    });

    expect(res.statusCode).toBe(401);
    await app.close();
  });

  it('verifies HMAC over raw pretty-printed JSON and handles installation.created idempotently', async () => {
    const { app, db, installationSyncQueue } = await setup();
    const prettyBody = JSON.stringify(
      {
        action: 'created',
        installation: {
          id: 99,
          repository_selection: 'all',
          account: { id: 500, login: 'acme-org', type: 'Organization' },
        },
      },
      null,
      2,
    );
    const sig = sign(prettyBody, secret);

    const first = await app.inject({
      method: 'POST',
      url: '/webhooks/github',
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'installation',
        'x-github-delivery': 'deliv-1',
        'x-hub-signature-256': sig,
      },
      payload: prettyBody,
    });
    expect(first.statusCode).toBe(202);
    expect(db.upsertInstallation).toHaveBeenCalledTimes(1);
    expect(installationSyncQueue.add).toHaveBeenCalledTimes(1);

    const duplicate = await app.inject({
      method: 'POST',
      url: '/webhooks/github',
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'installation',
        'x-github-delivery': 'deliv-1',
        'x-hub-signature-256': sig,
      },
      payload: prettyBody,
    });
    expect(duplicate.statusCode).toBe(202);
    expect(duplicate.json()).toEqual({ status: 'duplicate' });
    expect(db.upsertInstallation).toHaveBeenCalledTimes(1);
    await app.close();
  });

  it('handles installation_repositories.added, repository.archived, push config update, and marketplace_purchase', async () => {
    const { app, db, repoScanQueue } = await setup();

    const addedPayload = JSON.stringify({
      action: 'added',
      installation: { id: 77 },
      repositories_added: [{ id: 1001, name: 'web', full_name: 'acme/web', private: false }],
    });
    await app.inject({
      method: 'POST',
      url: '/webhooks/github',
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'installation_repositories',
        'x-github-delivery': 'deliv-2',
        'x-hub-signature-256': sign(addedPayload, secret),
      },
      payload: addedPayload,
    });
    expect(db.upsertRepositories).toHaveBeenCalledTimes(1);
    expect(repoScanQueue.addBulk).toHaveBeenCalledTimes(1);

    const archivedPayload = JSON.stringify({
      action: 'archived',
      repository: { id: 1001 },
    });
    await app.inject({
      method: 'POST',
      url: '/webhooks/github',
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'repository',
        'x-github-delivery': 'deliv-3',
        'x-hub-signature-256': sign(archivedPayload, secret),
      },
      payload: archivedPayload,
    });
    expect(db.updateRepositoryMetadata).toHaveBeenCalledWith({ id: 1001, isArchived: true });

    const pushPayload = JSON.stringify({
      ref: 'refs/heads/main',
      installation: { id: 77 },
      repository: {
        id: 1001,
        name: 'web',
        default_branch: 'main',
        owner: { login: 'acme' },
        archived: false,
      },
      commits: [{ added: [], modified: ['.github/yearguard.yml'] }],
    });
    await app.inject({
      method: 'POST',
      url: '/webhooks/github',
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'push',
        'x-github-delivery': 'deliv-4',
        'x-hub-signature-256': sign(pushPayload, secret),
      },
      payload: pushPayload,
    });
    expect(repoScanQueue.add).toHaveBeenCalledTimes(1);

    const marketPayload = JSON.stringify({
      action: 'purchased',
      marketplace_purchase: {
        account: { id: 500 },
        plan: { name: 'Pro' },
      },
    });
    await app.inject({
      method: 'POST',
      url: '/webhooks/github',
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'marketplace_purchase',
        'x-github-delivery': 'deliv-5',
        'x-hub-signature-256': sign(marketPayload, secret),
      },
      payload: marketPayload,
    });
    expect(db.updateInstallationPlan).toHaveBeenCalledWith(500, 'pro');
    await app.close();
  });

  it('serves health checks and enforces auth on /admin/sweep', async () => {
    const { app } = await setup();

    const health = await app.inject({ method: 'GET', url: '/healthz' });
    expect(health.statusCode).toBe(200);

    const ready = await app.inject({ method: 'GET', url: '/readyz' });
    expect(ready.statusCode).toBe(200);

    const unauthorized = await app.inject({ method: 'POST', url: '/admin/sweep', payload: {} });
    expect(unauthorized.statusCode).toBe(401);

    const authorized = await app.inject({
      method: 'POST',
      url: '/admin/sweep',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { targetYear: 2027, windowSeconds: 60 },
    });
    expect(authorized.statusCode).toBe(202);
    expect(authorized.json()).toMatchObject({ sweepRunId: 42, targetYear: 2027 });
    await app.close();
  });

  it('serves landing, privacy, and terms HTML pages for GitHub Marketplace', async () => {
    const { app } = await setup();

    const home = await app.inject({ method: 'GET', url: '/' });
    expect(home.statusCode).toBe(200);
    expect(home.headers['content-type']).toContain('text/html');
    expect(home.body).toContain('href="/privacy"');
    expect(home.body).toContain('href="/terms"');

    const privacy = await app.inject({ method: 'GET', url: '/privacy' });
    expect(privacy.statusCode).toBe(200);
    expect(privacy.headers['content-type']).toContain('text/html');
    expect(privacy.body).toContain('Privacy Policy');
    expect(privacy.body).toContain('Data We Do Not Store');

    const terms = await app.inject({ method: 'GET', url: '/terms' });
    expect(terms.statusCode).toBe(200);
    expect(terms.headers['content-type']).toContain('text/html');
    expect(terms.body).toContain('Terms of Service');
    expect(terms.body).toContain('MIT-licensed');

    await app.close();
  });
});
