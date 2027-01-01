import { createHash, randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';

const MAX_DELAY_MS = 60 * 60 * 1000; // Cap single backoff at 1 hour
const DEFAULT_SECONDARY_DELAY_MS = 60_000;

interface HeaderLikeError {
  status?: number;
  message?: string;
  response?: {
    status?: number;
    headers?: Record<string, string | string[] | number | undefined>;
  };
}

function readHeader(
  headers: Record<string, string | string[] | number | undefined> | undefined,
  name: string,
): string | undefined {
  if (!headers) {
    return undefined;
  }
  const value = headers[name] ?? headers[name.toLowerCase()];
  if (value === undefined) {
    return undefined;
  }
  return Array.isArray(value) ? value[0] : String(value);
}

export function parseRateLimitDelayMs(error: unknown, nowMs: number = Date.now()): number | null {
  if (!error || typeof error !== 'object') {
    return null;
  }

  const err = error as HeaderLikeError;
  const status = err.status ?? err.response?.status;
  if (status !== 403 && status !== 429) {
    return null;
  }

  const headers = err.response?.headers;
  const retryAfterRaw = readHeader(headers, 'retry-after');
  if (retryAfterRaw !== undefined) {
    const seconds = Number.parseFloat(retryAfterRaw);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.min(Math.max(Math.ceil(seconds * 1000), 1000) + 1000, MAX_DELAY_MS);
    }
    const parsedDate = Date.parse(retryAfterRaw);
    if (Number.isFinite(parsedDate)) {
      return Math.min(Math.max(parsedDate - nowMs, 1000) + 1000, MAX_DELAY_MS);
    }
  }

  const remaining = readHeader(headers, 'x-ratelimit-remaining');
  const resetRaw = readHeader(headers, 'x-ratelimit-reset');
  if (remaining === '0' && resetRaw !== undefined) {
    const resetSeconds = Number.parseInt(resetRaw, 10);
    if (Number.isFinite(resetSeconds)) {
      const waitMs = resetSeconds * 1000 - nowMs;
      return Math.min(Math.max(waitMs, 1000) + 2000, MAX_DELAY_MS);
    }
  }

  const message = (err.message ?? '').toLowerCase();
  if (
    status === 429 ||
    message.includes('rate limit') ||
    message.includes('secondary rate') ||
    message.includes('abuse detection')
  ) {
    return DEFAULT_SECONDARY_DELAY_MS;
  }

  return null;
}

export function computeStaggerDelayMs(
  installationId: number,
  repoId: number,
  targetYear: number,
  windowSeconds: number,
): number {
  if (windowSeconds <= 0) {
    return 0;
  }

  const digest = createHash('sha256')
    .update(`${installationId}:${repoId}:${targetYear}`)
    .digest();
  const bucket = digest.readUInt32BE(0);
  const windowMs = windowSeconds * 1000;
  return Math.floor((bucket / 0x1_0000_0000) * windowMs);
}

const ACQUIRE_SLOT_LUA = `
  local key = KEYS[1]
  local now = tonumber(ARGV[1])
  local expiresAt = tonumber(ARGV[2])
  local maxConcurrent = tonumber(ARGV[3])
  local token = ARGV[4]
  local ttlMs = tonumber(ARGV[5])

  redis.call('ZREMRANGEBYSCORE', key, '-inf', now)
  if redis.call('ZCARD', key) < maxConcurrent then
    redis.call('ZADD', key, expiresAt, token)
    redis.call('PEXPIRE', key, ttlMs)
    return 1
  end
  return 0
`;

export class InstallationRateGuard {
  constructor(private readonly redis: Redis) {}

  private cooldownKey(installationId: number): string {
    return `yg:cooldown:${installationId}`;
  }

  private slotKey(installationId: number): string {
    return `yg:slots:${installationId}`;
  }

  async checkCooldown(installationId: number): Promise<number> {
    const ttlMs = await this.redis.pttl(this.cooldownKey(installationId));
    return ttlMs > 0 ? ttlMs : 0;
  }

  async setCooldown(installationId: number, delayMs: number): Promise<void> {
    const safeMs = Math.max(Math.min(Math.ceil(delayMs), MAX_DELAY_MS), 1000);
    await this.redis.set(this.cooldownKey(installationId), '1', 'PX', safeMs);
  }

  async acquireSlot(
    installationId: number,
    maxConcurrent: number,
    ttlMs: number = 120_000,
  ): Promise<string | null> {
    const now = Date.now();
    const token = randomUUID();
    const acquired = await this.redis.eval(
      ACQUIRE_SLOT_LUA,
      1,
      this.slotKey(installationId),
      String(now),
      String(now + ttlMs),
      String(maxConcurrent),
      token,
      String(ttlMs + 5000),
    );
    return acquired === 1 ? token : null;
  }

  async releaseSlot(installationId: number, token: string): Promise<void> {
    await this.redis.zrem(this.slotKey(installationId), token);
  }
}
