import { z } from 'zod';

const BooleanEnv = z
  .enum(['true', 'false', '1', '0'])
  .optional()
  .transform((v) => v === 'true' || v === '1');

const EnvSchema = z.object({
  ROLE: z.enum(['all', 'server', 'worker', 'scheduler']).default('all'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  HOST: z.string().min(1).default('0.0.0.0'),
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),
  DATABASE_URL: z.string().min(1),
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(20),
  REDIS_URL: z.string().min(1),
  GITHUB_APP_ID: z.string().min(1),
  GITHUB_PRIVATE_KEY: z.string().optional(),
  GITHUB_PRIVATE_KEY_BASE64: z.string().optional(),
  GITHUB_WEBHOOK_SECRET: z.string().min(1),
  GITHUB_APP_SLUG: z.string().min(1).default('yearguard'),
  ADMIN_API_TOKEN: z.string().optional(),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(200).default(10),
  INSTALL_MAX_CONCURRENT_SCANS: z.coerce.number().int().min(1).max(20).default(2),
  SWEEP_WINDOW_SECONDS: z.coerce.number().int().min(1).max(86400 * 7).default(21600),
  SWEEP_BATCH_SIZE: z.coerce.number().int().min(1).max(5000).default(500),
  SWEEP_CRON: z.string().min(1).default('0 * * * *'),
  DRY_RUN: BooleanEnv,
});

export interface AppEnv {
  ROLE: 'all' | 'server' | 'worker' | 'scheduler';
  PORT: number;
  HOST: string;
  LOG_LEVEL: 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'silent';
  DATABASE_URL: string;
  DATABASE_POOL_MAX: number;
  REDIS_URL: string;
  GITHUB_APP_ID: string;
  GITHUB_PRIVATE_KEY: string;
  GITHUB_WEBHOOK_SECRET: string;
  GITHUB_APP_SLUG: string;
  ADMIN_API_TOKEN?: string;
  WORKER_CONCURRENCY: number;
  INSTALL_MAX_CONCURRENT_SCANS: number;
  SWEEP_WINDOW_SECONDS: number;
  SWEEP_BATCH_SIZE: number;
  SWEEP_CRON: string;
  DRY_RUN: boolean;
}

function normalizePrivateKey(rawKey?: string, base64Key?: string): string {
  if (rawKey && rawKey.trim().length > 0) {
    return rawKey.replaceAll('\\n', '\n');
  }
  if (base64Key && base64Key.trim().length > 0) {
    return Buffer.from(base64Key.trim(), 'base64').toString('utf8');
  }
  throw new Error('Either GITHUB_PRIVATE_KEY or GITHUB_PRIVATE_KEY_BASE64 must be configured.');
}

export function loadEnv(source: NodeJS.ProcessEnv = process.env): AppEnv {
  const parsed = EnvSchema.parse(source);
  const privateKey = normalizePrivateKey(
    parsed.GITHUB_PRIVATE_KEY,
    parsed.GITHUB_PRIVATE_KEY_BASE64,
  );

  return {
    ROLE: parsed.ROLE,
    PORT: parsed.PORT,
    HOST: parsed.HOST,
    LOG_LEVEL: parsed.LOG_LEVEL,
    DATABASE_URL: parsed.DATABASE_URL,
    DATABASE_POOL_MAX: parsed.DATABASE_POOL_MAX,
    REDIS_URL: parsed.REDIS_URL,
    GITHUB_APP_ID: parsed.GITHUB_APP_ID,
    GITHUB_PRIVATE_KEY: privateKey,
    GITHUB_WEBHOOK_SECRET: parsed.GITHUB_WEBHOOK_SECRET,
    GITHUB_APP_SLUG: parsed.GITHUB_APP_SLUG,
    ADMIN_API_TOKEN: parsed.ADMIN_API_TOKEN?.trim() || undefined,
    WORKER_CONCURRENCY: parsed.WORKER_CONCURRENCY,
    INSTALL_MAX_CONCURRENT_SCANS: parsed.INSTALL_MAX_CONCURRENT_SCANS,
    SWEEP_WINDOW_SECONDS: parsed.SWEEP_WINDOW_SECONDS,
    SWEEP_BATCH_SIZE: parsed.SWEEP_BATCH_SIZE,
    SWEEP_CRON: parsed.SWEEP_CRON,
    DRY_RUN: parsed.DRY_RUN,
  };
}
