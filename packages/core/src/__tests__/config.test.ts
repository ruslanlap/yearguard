import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, parseConfigYaml, resolveConfig, resolveTargetYear } from '../config.js';

describe('config helpers', () => {
  it('parses valid partial YAML config', () => {
    const partial = parseConfigYaml([
      'mode: auto',
      'yearFormat: replace',
      'pr:',
      '  draft: true',
      '  labels:',
      '    - license',
    ].join('\n'));

    expect(partial.mode).toBe('auto');
    expect(partial.yearFormat).toBe('replace');
    expect(partial.pr).toEqual({ draft: true, labels: ['license'] });
  });

  it('rejects unknown keys and invalid values', () => {
    expect(() => parseConfigYaml('unknownOption: true')).toThrow(/Invalid YearGuard configuration/);
    expect(() => parseConfigYaml('mode: invalid')).toThrow(/Invalid YearGuard configuration/);
    expect(() => parseConfigYaml('- list')).toThrow(/mapping object/);
  });

  it('deep-merges org, repo, and override configs cleanly', () => {
    const resolved = resolveConfig(
      {
        mode: 'commit',
        pr: { labels: ['org-label'], draft: true },
        schedule: { skipForks: false },
      },
      {
        pr: { title: 'Update year to {{year}}' },
      },
      {
        mode: 'pr',
      },
    );

    expect(resolved.mode).toBe('pr');
    expect(resolved.pr.labels).toEqual(['org-label']);
    expect(resolved.pr.draft).toBe(true);
    expect(resolved.pr.title).toBe('Update year to {{year}}');
    expect(resolved.pr.branchPrefix).toBe(DEFAULT_CONFIG.pr.branchPrefix);
    expect(resolved.schedule.skipForks).toBe(false);
    expect(resolved.schedule.skipArchived).toBe(true);
  });

  it('resolves target year using timezone with UTC fallback', () => {
    // 2026-12-31T23:30:00Z is already 2027-01-01 in Europe/Kyiv (+02:00)
    const boundary = new Date('2026-12-31T23:30:00Z');
    expect(resolveTargetYear({ targetYear: 'auto', timezone: 'UTC' }, boundary)).toBe(2026);
    expect(resolveTargetYear({ targetYear: 'auto', timezone: 'Europe/Kyiv' }, boundary)).toBe(2027);
    expect(resolveTargetYear({ targetYear: 2030, timezone: 'UTC' }, boundary)).toBe(2030);
    expect(resolveTargetYear({ targetYear: 'auto', timezone: 'Invalid/Zone' }, boundary)).toBe(2026);
  });
});
