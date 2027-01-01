import { createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyPluginAsync } from 'fastify';
import type { Queue } from 'bullmq';
import type { Logger } from 'pino';
import type { DbRepository } from '../db/repository.js';
import type { AppMetrics } from '../metrics.js';
import {
  buildScanJobId,
  buildSyncJobId,
  type InstallationSyncJobData,
  type RepoScanJobData,
} from '../queue/queues.js';

declare module 'fastify' {
  interface FastifyRequest {
    rawBody?: Buffer;
  }
}

export interface WebhookPluginOptions {
  webhookSecret: string;
  db: DbRepository;
  installationSyncQueue: Pick<Queue<InstallationSyncJobData>, 'add' | 'addBulk'>;
  repoScanQueue: Pick<Queue<RepoScanJobData>, 'add' | 'addBulk'>;
  logger: Logger;
  metrics: AppMetrics;
  defaultDryRun: boolean;
}

export function verifyWebhookSignature(
  rawBody: Buffer,
  signatureHeader: string | undefined,
  secret: string,
): boolean {
  if (!signatureHeader || !signatureHeader.startsWith('sha256=')) {
    return false;
  }

  const expectedHex = createHmac('sha256', secret).update(rawBody).digest('hex');
  const providedHex = signatureHeader.slice('sha256='.length);

  if (providedHex.length !== expectedHex.length) {
    return false;
  }

  return timingSafeEqual(Buffer.from(expectedHex, 'utf8'), Buffer.from(providedHex, 'utf8'));
}

const CONFIG_PATHS = new Set(['.github/yearguard.yml', '.yearguard.yml']);

function touchesYearGuardConfig(commits: unknown): boolean {
  if (!Array.isArray(commits)) {
    return false;
  }
  for (const commit of commits) {
    if (!commit || typeof commit !== 'object') {
      continue;
    }
    const c = commit as { added?: unknown; modified?: unknown };
    const changedFiles = [
      ...(Array.isArray(c.added) ? c.added : []),
      ...(Array.isArray(c.modified) ? c.modified : []),
    ];
    if (changedFiles.some((f) => typeof f === 'string' && CONFIG_PATHS.has(f))) {
      return true;
    }
  }
  return false;
}

function splitFullName(fullName: string): { owner: string; name: string } {
  const idx = fullName.indexOf('/');
  if (idx === -1) {
    return { owner: '', name: fullName };
  }
  return { owner: fullName.slice(0, idx), name: fullName.slice(idx + 1) };
}

export const webhookPlugin: FastifyPluginAsync<WebhookPluginOptions> = async (fastify, opts) => {
  fastify.removeContentTypeParser('application/json');
  fastify.addContentTypeParser(
    'application/json',
    { parseAs: 'buffer' },
    (req, body: Buffer, done) => {
      req.rawBody = body;
      try {
        const parsed = body.length > 0 ? JSON.parse(body.toString('utf8')) : {};
        done(null, parsed);
      } catch (error) {
        done(error as Error, undefined);
      }
    },
  );

  fastify.post('/webhooks/github', async (req, reply) => {
    const event = String(req.headers['x-github-event'] ?? 'unknown');
    const deliveryId = String(req.headers['x-github-delivery'] ?? '');
    const signature = req.headers['x-hub-signature-256'] as string | undefined;

    if (!req.rawBody || !verifyWebhookSignature(req.rawBody, signature, opts.webhookSecret)) {
      opts.metrics.webhooksTotal.inc({ event, outcome: 'invalid_signature' });
      return reply.code(401).send({ error: 'Invalid webhook signature' });
    }

    if (deliveryId) {
      const isNew = await opts.db.recordWebhookDelivery(deliveryId, event);
      if (!isNew) {
        opts.metrics.webhooksTotal.inc({ event, outcome: 'duplicate' });
        return reply.code(202).send({ status: 'duplicate' });
      }
    }

    const payload = req.body as Record<string, any>;
    const action = typeof payload?.action === 'string' ? payload.action : '';
    const currentYear = new Date().getUTCFullYear();

    try {
      switch (event) {
        case 'installation': {
          const inst = payload.installation;
          if (!inst?.id) {
            break;
          }
          if (action === 'created') {
            await opts.db.upsertInstallation({
              id: inst.id,
              accountId: inst.account?.id ?? 0,
              accountLogin: inst.account?.login ?? 'unknown',
              accountType: inst.account?.type ?? 'User',
              targetSelection: inst.repository_selection ?? 'all',
            });
            await opts.installationSyncQueue.add(
              'sync-installation',
              {
                installationId: inst.id,
                triggeredBy: 'webhook:installation.created',
                targetYear: currentYear,
              },
              { jobId: buildSyncJobId(inst.id) },
            );
          } else if (action === 'deleted') {
            await opts.db.markInstallationDeleted(inst.id);
          } else if (action === 'suspend') {
            await opts.db.markInstallationSuspended(inst.id, true);
          } else if (action === 'unsuspend') {
            await opts.db.markInstallationSuspended(inst.id, false);
          }
          break;
        }

        case 'installation_repositories': {
          const installationId = payload.installation?.id;
          if (!installationId) {
            break;
          }
          if (action === 'added' && Array.isArray(payload.repositories_added)) {
            const added = payload.repositories_added.map((repo: Record<string, any>) => {
              const { owner, name } = splitFullName(String(repo.full_name ?? ''));
              return {
                id: Number(repo.id),
                installationId: Number(installationId),
                owner,
                name: repo.name ?? name,
                fullName: String(repo.full_name ?? `${owner}/${name}`),
                isPrivate: Boolean(repo.private),
              };
            });
            await opts.db.upsertRepositories(added);

            await opts.repoScanQueue.addBulk(
              added.map((repo: { id: number; installationId: number; owner: string; name: string }) => ({
                name: 'scan-repo',
                data: {
                  installationId: repo.installationId,
                  repoId: repo.id,
                  owner: repo.owner,
                  name: repo.name,
                  targetYear: currentYear,
                  dryRun: opts.defaultDryRun,
                  triggeredBy: 'webhook:installation_repositories.added',
                },
                opts: {
                  jobId: buildScanJobId(repo.id, currentYear),
                },
              })),
            );
          } else if (action === 'removed' && Array.isArray(payload.repositories_removed)) {
            const ids = payload.repositories_removed.map((r: Record<string, any>) => Number(r.id));
            await opts.db.deactivateRepositories(Number(installationId), ids);
          }
          break;
        }

        case 'repository': {
          const repo = payload.repository;
          if (!repo?.id) {
            break;
          }
          if (action === 'archived') {
            await opts.db.updateRepositoryMetadata({ id: Number(repo.id), isArchived: true });
          } else if (action === 'unarchived') {
            await opts.db.updateRepositoryMetadata({ id: Number(repo.id), isArchived: false });
          } else if (action === 'deleted') {
            await opts.db.updateRepositoryMetadata({ id: Number(repo.id), active: false });
          } else if (action === 'renamed') {
            await opts.db.updateRepositoryMetadata({
              id: Number(repo.id),
              owner: repo.owner?.login,
              name: repo.name,
              fullName: repo.full_name,
              defaultBranch: repo.default_branch,
            });
          }
          break;
        }

        case 'push': {
          const repo = payload.repository;
          const installationId = payload.installation?.id;
          if (!repo?.id || !installationId) {
            break;
          }
          const defaultBranchRef = `refs/heads/${repo.default_branch ?? 'main'}`;
          if (payload.ref === defaultBranchRef && touchesYearGuardConfig(payload.commits)) {
            await opts.repoScanQueue.add(
              'scan-repo',
              {
                installationId: Number(installationId),
                repoId: Number(repo.id),
                owner: String(repo.owner?.login ?? repo.owner?.name ?? ''),
                name: String(repo.name),
                targetYear: currentYear,
                isArchived: Boolean(repo.archived),
                dryRun: opts.defaultDryRun,
                triggeredBy: 'webhook:config_push',
              },
              {
                jobId: `${buildScanJobId(Number(repo.id), currentYear)}:cfg:${deliveryId || Date.now()}`,
              },
            );
          }
          break;
        }

        case 'marketplace_purchase': {
          const accountId = payload.marketplace_purchase?.account?.id;
          if (!accountId) {
            break;
          }
          const planName =
            action === 'cancelled'
              ? 'free'
              : String(payload.marketplace_purchase?.plan?.name ?? 'free').toLowerCase();
          await opts.db.updateInstallationPlan(Number(accountId), planName);
          break;
        }

        default:
          break;
      }

      opts.metrics.webhooksTotal.inc({ event, outcome: 'accepted' });
      return reply.code(202).send({ status: 'accepted' });
    } catch (error) {
      opts.metrics.webhooksTotal.inc({ event, outcome: 'error' });
      opts.logger.error({ event, deliveryId, err: error }, 'Failed processing GitHub webhook');
      return reply.code(500).send({ error: 'Webhook processing failed' });
    }
  });
};
