import { describe, expect, it } from 'vitest';
import { buildPrBody, buildStepSummary, renderTemplate } from '../formatter.js';
import { updateCopyrightText } from '../updater.js';

describe('formatter helpers', () => {
  it('renders template placeholders', () => {
    expect(
      renderTemplate('chore({{repo}}): bump to {{year}} ({{count}} files)', {
        year: 2027,
        repo: 'acme/app',
        count: 2,
      }),
    ).toBe('chore(acme/app): bump to 2027 (2 files)');
  });

  it('builds readable PR body and step summary', () => {
    const license = updateCopyrightText('Copyright (c) 2026 Acme\n', {
      filePath: 'LICENSE',
      targetYear: 2027,
    });
    const readme = updateCopyrightText('# App\nNo copyright here\n', {
      filePath: 'README.md',
      targetYear: 2027,
    });

    const prBody = buildPrBody([license, readme], 2027);
    expect(prBody).toContain('`LICENSE`');
    expect(prBody).not.toContain('`README.md`');
    expect(prBody).toContain('-Copyright (c) 2026 Acme');
    expect(prBody).toContain('+Copyright (c) 2026-2027 Acme');

    const summary = buildStepSummary([license, readme], 2027, 'pr', true);
    expect(summary).toContain('Dry Run');
    expect(summary).toContain('Files changed: **1**');

    const noopSummary = buildStepSummary([readme], 2027, 'pr', false);
    expect(noopSummary).toContain('already up to date');
  });
});
