import { describe, expect, it } from 'vitest';
import { updateCopyrightText } from '../updater.js';

describe('updateCopyrightText', () => {
  it('updates a single year in range mode by default', () => {
    const input = 'MIT License\n\nCopyright (c) 2026 Acme Corp\n';
    const result = updateCopyrightText(input, { filePath: 'LICENSE', targetYear: 2027 });

    expect(result.changed).toBe(true);
    expect(result.updatedContent).toBe('MIT License\n\nCopyright (c) 2026-2027 Acme Corp\n');
    expect(result.changes).toEqual([
      {
        lineNumber: 3,
        before: 'Copyright (c) 2026 Acme Corp',
        after: 'Copyright (c) 2026-2027 Acme Corp',
      },
    ]);
  });

  it('replaces a single year when yearFormat is replace', () => {
    const input = 'Copyright (c) 2026 Acme Corp\n';
    const result = updateCopyrightText(input, {
      filePath: 'LICENSE',
      targetYear: 2027,
      yearFormat: 'replace',
    });

    expect(result.changed).toBe(true);
    expect(result.updatedContent).toBe('Copyright (c) 2027 Acme Corp\n');
  });

  it('updates existing ranges while preserving hyphen, en-dash, and spaced separators', () => {
    const input = [
      'Copyright 2020-2026 Alpha',
      'Copyright © 2020–2026 Beta',
      'Copyright (C) 2020 - 2026 Gamma',
      'Copyright 2020, 2022, 2024-2026 Delta',
    ].join('\n');

    const result = updateCopyrightText(input, {
      filePath: 'LICENCE',
      targetYear: 2027,
      rangeSeparator: 'preserve',
    });

    expect(result.changed).toBe(true);
    expect(result.updatedContent).toBe(
      [
        'Copyright 2020-2027 Alpha',
        'Copyright © 2020–2027 Beta',
        'Copyright (C) 2020 - 2027 Gamma',
        'Copyright 2020, 2022, 2024-2027 Delta',
      ].join('\n'),
    );
  });

  it('applies configured rangeSeparator override', () => {
    const input = 'Copyright 2022-2026 Acme\n';
    const result = updateCopyrightText(input, {
      filePath: 'LICENSE',
      targetYear: 2027,
      rangeSeparator: '–',
    });

    expect(result.updatedContent).toBe('Copyright 2022–2027 Acme\n');
  });

  it('updates comma-separated single years by extending the trailing year', () => {
    const input = 'Copyright 2020, 2023, 2026 Acme\n';
    const result = updateCopyrightText(input, {
      filePath: 'LICENSE',
      targetYear: 2027,
      yearFormat: 'range',
    });

    expect(result.updatedContent).toBe('Copyright 2020, 2023, 2026-2027 Acme\n');
  });

  it('leaves present, current, and future years untouched', () => {
    const input = [
      'Copyright 2020-present Acme',
      'Copyright 2020-Present Acme',
      'Copyright 2027 Acme',
      'Copyright 2020-2027 Acme',
      'Copyright 2028 Acme',
    ].join('\n');

    const result = updateCopyrightText(input, { filePath: 'LICENSE', targetYear: 2027 });
    expect(result.changed).toBe(false);
    expect(result.updatedContent).toBe(input);
  });

  it('handles standalone symbols and HTML entities in READMEs without prose false positives', () => {
    const input = [
      '# My Project',
      '',
      '© 2026 Acme Corp',
      '> &copy; 2024-2026 Acme Corp',
      '- &#169; 2025 Acme Corp',
      '<footer>&#xA9; 2026 Acme Corp</footer>',
      'Option (c) 2026 items are included in the report.',
      'Released on 2026-01-01 by Acme Corp.',
      'Copyright 2026-01-01 notes are archival.',
    ].join('\n');

    const result = updateCopyrightText(input, { filePath: 'README.md', targetYear: 2027 });
    expect(result.updatedContent).toBe(
      [
        '# My Project',
        '',
        '© 2026-2027 Acme Corp',
        '> &copy; 2024-2027 Acme Corp',
        '- &#169; 2025-2027 Acme Corp',
        '<footer>&#xA9; 2026-2027 Acme Corp</footer>',
        'Option (c) 2026 items are included in the report.',
        'Released on 2026-01-01 by Acme Corp.',
        'Copyright 2026-01-01 notes are archival.',
      ].join('\n'),
    );
  });

  it('does not modify lines inside Markdown fenced code blocks', () => {
    const input = [
      '# Example',
      '',
      '```text',
      'Copyright (c) 2026 Example Inside Fence',
      '```',
      '',
      '~~~md',
      '© 2025 Tilde Fence',
      '~~~',
      '',
      'Copyright (c) 2026 Real Owner',
    ].join('\n');

    const result = updateCopyrightText(input, { filePath: 'README.md', targetYear: 2027 });
    expect(result.changes).toHaveLength(1);
    expect(result.changes[0]?.lineNumber).toBe(11);
    expect(result.updatedContent).toContain('Copyright (c) 2026 Example Inside Fence');
    expect(result.updatedContent).toContain('© 2025 Tilde Fence');
    expect(result.updatedContent).toContain('Copyright (c) 2026-2027 Real Owner');
  });

  it('protects FSF GPL/LGPL preambles and Apache placeholders', () => {
    const input = [
      'Copyright (C) 2007 Free Software Foundation, Inc. <https://fsf.org/>',
      'Copyright (C) 1991, 1999 Free Software Foundation, Inc.',
      'Copyright [yyyy] [name of copyright owner]',
      'Copyright <year> Your Name',
      'Copyright (C) 2026 My Project Authors',
    ].join('\n');

    const result = updateCopyrightText(input, { filePath: 'COPYING', targetYear: 2027 });
    expect(result.changes).toHaveLength(1);
    expect(result.changes[0]?.after).toBe('Copyright (C) 2026-2027 My Project Authors');
    expect(result.skippedReasons).toContain('protected_preamble');
  });

  it('respects file, next-line, and inline ignore directives', () => {
    const fileIgnored = '<!-- yearguard-ignore-file -->\nCopyright (c) 2026 Acme\n';
    expect(
      updateCopyrightText(fileIgnored, { filePath: 'README.md', targetYear: 2027 }),
    ).toMatchObject({ changed: false, skippedReasons: ['ignored_by_directive'] });

    const lineIgnored = [
      '<!-- yearguard-ignore-next-line -->',
      'Copyright (c) 2025 Frozen Vendor',
      'Copyright (c) 2026 Inline Ignored <!-- yearguard-ignore-line -->',
      'Copyright (c) 2026 Active Owner',
    ].join('\n');

    const result = updateCopyrightText(lineIgnored, { filePath: 'README.md', targetYear: 2027 });
    expect(result.changes).toHaveLength(1);
    expect(result.changes[0]?.lineNumber).toBe(4);
  });

  it('filters by holders allowlist and excludeHolders denylist', () => {
    const input = [
      'Copyright (c) 2026 Acme Corp',
      'Copyright (c) 2026 ThirdParty Inc',
      'Copyright (c) 2026 Acme Legacy Division',
    ].join('\n');

    const result = updateCopyrightText(input, {
      filePath: 'NOTICE',
      targetYear: 2027,
      holders: ['acme'],
      excludeHolders: ['legacy'],
    });

    expect(result.changes).toHaveLength(1);
    expect(result.changes[0]?.after).toBe('Copyright (c) 2026-2027 Acme Corp');
  });

  it('preserves CRLF line endings and absence of trailing newline', () => {
    const input = 'MIT License\r\nCopyright (c) 2026 Acme';
    const result = updateCopyrightText(input, { filePath: 'LICENSE', targetYear: 2027 });
    expect(result.updatedContent).toBe('MIT License\r\nCopyright (c) 2026-2027 Acme');
  });

  it('handles pathological markdown/html prefix lines in linear time (ReDoS guard)', () => {
    const input = [
      '-'.repeat(5000),
      '*'.repeat(5000) + ' © foo',
      '_'.repeat(5000) + ' © 2026 Acme',
      ' '.repeat(5000) + 'Copyright ' + '   '.repeat(1000) + 'foo',
      '<div>'.repeat(200) + '© 2026 Acme',
    ].join('\n');

    const start = performance.now();
    const result = updateCopyrightText(input, { filePath: 'README.md', targetYear: 2027 });
    const elapsedMs = performance.now() - start;

    expect(elapsedMs).toBeLessThan(100);
    expect(result.changes).toHaveLength(2);
    expect(result.changes[0]?.lineNumber).toBe(3);
    expect(result.changes[0]?.after).toBe('_'.repeat(5000) + ' © 2026-2027 Acme');
    expect(result.changes[1]?.lineNumber).toBe(5);
    expect(result.changes[1]?.after).toBe('<div>'.repeat(200) + '© 2026-2027 Acme');
  });
});
