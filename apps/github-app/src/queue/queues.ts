import { Queue } from 'bullmq';
import type { Redis } from 'ioredis';

export const INSTALLATION_SYNC_QUEUE = 'yearguard-installation-sync';
export const REPO_SCAN_QUEUE = 'yearguard-repo-scan';

export interface InstallationSyncJobData {
  installationId: number;
  triggeredBy: string;
  targetYear?: number;
}

export interface RepoScanJobData {
  installationId: number;
  repoId: number;
  owner: string;
  name: string;
  targetYear: number;
  isArchived?: boolean;
  dryRun?: boolean;
  triggeredBy: string;
}

export function buildSyncJobId(installationId: number, bucketMs: number = Date.now()): string {
  const bucket = Math.floor(bucketMs / 60_000);
  return `sync:${installationId}:${bucket}`;
}

export function buildScanJobId(repoId: number, targetYear: number): string {
  return `scan:${repoId}:${targetYear}`;
}

export function createQueues(connection: Redis): {
  installationSyncQueue: Queue<InstallationSyncJobData>;
  repoScanQueue: Queue<RepoScanJobData>;
} {
  const defaultJobOptions = {
    attempts: 6,
    backoff: {
      type: 'exponential' as const,
      delay: 5_000,
    },
    removeOnComplete: {
      age: 86_400,
      count: 10_000,
    },
    removeOnFail: {
      age: 604_800,
      count: 5_000,
    },
  };

  const installationSyncQueue = new Queue<InstallationSyncJobData>(INSTALLATION_SYNC_QUEUE, {
    connection,
    defaultJobOptions,
  });

  const repoScanQueue = new Queue<RepoScanJobData>(REPO_SCAN_QUEUE, {
    connection,
    defaultJobOptions,
  });

  return { installationSyncQueue, repoScanQueue };
}
