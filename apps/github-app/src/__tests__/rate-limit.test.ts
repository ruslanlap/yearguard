import { describe, expect, it } from 'vitest';
import { computeStaggerDelayMs, parseRateLimitDelayMs } from '../github/rate-limit.js';

describe('rate-limit helpers', () => {
  it('parses Retry-After seconds header', () => {
    const delay = parseRateLimitDelayMs({
      status: 429,
      response: { headers: { 'retry-after': '30' } },
    });
    expect(delay).toBe(31_000);
  });

  it('parses x-ratelimit-reset when remaining is 0', () => {
    const nowMs = 1_700_000_000_000;
    const resetSec = Math.floor(nowMs / 1000) + 120;
    const delay = parseRateLimitDelayMs(
      {
        status: 403,
        response: {
          headers: {
            'x-ratelimit-remaining': '0',
            'x-ratelimit-reset': String(resetSec),
          },
        },
      },
      nowMs,
    );
    expect(delay).toBe(122_000);
  });

  it('detects secondary rate limit messages and ignores non-rate-limit errors', () => {
    expect(
      parseRateLimitDelayMs({ status: 403, message: 'You have exceeded a secondary rate limit' }),
    ).toBe(60_000);
    expect(parseRateLimitDelayMs({ status: 404, message: 'Not Found' })).toBeNull();
    expect(parseRateLimitDelayMs({ status: 403, message: 'Resource not accessible' })).toBeNull();
  });

  it('computes deterministic stagger delays uniformly within window', () => {
    const a = computeStaggerDelayMs(10, 200, 2027, 21600);
    const b = computeStaggerDelayMs(10, 200, 2027, 21600);
    expect(a).toBe(b);
    expect(a).toBeGreaterThanOrEqual(0);
    expect(a).toBeLessThan(21600 * 1000);

    const samples = Array.from({ length: 100 }, (_, i) =>
      computeStaggerDelayMs(1, i + 1, 2027, 3600),
    );
    const unique = new Set(samples);
    expect(unique.size).toBeGreaterThan(95);
    expect(computeStaggerDelayMs(1, 1, 2027, 0)).toBe(0);
  });
});
