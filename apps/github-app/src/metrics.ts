import { Counter, Histogram, Registry, collectDefaultMetrics } from 'prom-client';

export interface AppMetrics {
  registry: Registry;
  webhooksTotal: Counter<'event' | 'outcome'>;
  repoScansTotal: Counter<'status'>;
  rateLimitDelaysTotal: Counter<'reason'>;
  repoScanDurationSeconds: Histogram<string>;
  sweepRunsTotal: Counter<'status'>;
}

export function createMetrics(): AppMetrics {
  const registry = new Registry();
  collectDefaultMetrics({ register: registry, prefix: 'yearguard_' });

  const webhooksTotal = new Counter({
    name: 'yearguard_webhooks_total',
    help: 'Total GitHub webhooks received by event and outcome.',
    labelNames: ['event', 'outcome'],
    registers: [registry],
  });

  const repoScansTotal = new Counter({
    name: 'yearguard_repo_scans_total',
    help: 'Total repository copyright scans grouped by terminal status.',
    labelNames: ['status'],
    registers: [registry],
  });

  const rateLimitDelaysTotal = new Counter({
    name: 'yearguard_rate_limit_delays_total',
    help: 'Total times jobs were delayed due to cooldown, concurrency slots, or GitHub rate limits.',
    labelNames: ['reason'],
    registers: [registry],
  });

  const repoScanDurationSeconds = new Histogram({
    name: 'yearguard_repo_scan_duration_seconds',
    help: 'Duration of repository scans in seconds.',
    buckets: [0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30],
    registers: [registry],
  });

  const sweepRunsTotal = new Counter({
    name: 'yearguard_sweep_runs_total',
    help: 'Total annual sweep enqueue runs grouped by outcome.',
    labelNames: ['status'],
    registers: [registry],
  });

  return {
    registry,
    webhooksTotal,
    repoScansTotal,
    rateLimitDelaysTotal,
    repoScanDurationSeconds,
    sweepRunsTotal,
  };
}
