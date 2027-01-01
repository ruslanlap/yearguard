import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runAction, type GitHubActionPublisher } from '../runner.js';

const tempDirs: string[] = [];

async function createTempRepo(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'yearguard-action-'));
  tempDirs.push(dir);

  for (const [relPath, content] of Object.entries(files)) {
    const abs = path.join(dir, relPath);
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, content, 'utf8');
  }
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe('github-action runAction', () => {
  it('scans workspace, skips ignored node_modules, and leaves files untouched in dry-run', async () => {
    const dir = await createTempRepo({
      LICENSE: 'MIT License\nCopyright (c) 2026 Acme\n',
      'LICENCE.md': 'Copyright 2024-2026 Acme\n',
      'README.md': '# App\n© 2026 Acme\n',
      'node_modules/pkg/LICENSE': 'Copyright (c) 2025 Vendor\n',
    });

    const result = await runAction({
      workspaceDir: dir,
      owner: 'acme',
      repo: 'demo',
      targetYear: 2027,
      dryRun: true,
    });

    expect(result.updated).toBe(false);
    expect(result.filesChecked).toBe(3);
    expect(result.filesChanged).toEqual(['LICENCE.md', 'LICENSE', 'README.md']);
    expect(result.summary).toContain('Dry Run');
    expect(await readFile(path.join(dir, 'LICENSE'), 'utf8')).toContain('2026 Acme');
  });

  it('publishes atomic PR payload respecting .github/yearguard.yml overrides', async () => {
    const dir = await createTempRepo({
      LICENSE: 'Copyright (c) 2026 Acme\n',
      'README.md': '# App\nCopyright (c) 2026 Acme\n',
      '.github/yearguard.yml': 'yearFormat: replace\npr:\n  labels:\n    - automated\n',
    });

    const publish = vi.fn().mockResolvedValue({
      action: 'pr_opened',
      commitSha: 'sha123',
      prNumber: 7,
      prUrl: 'https://github.com/acme/demo/pull/7',
    });
    const publisher: GitHubActionPublisher = { publish };

    const result = await runAction({
      workspaceDir: dir,
      owner: 'acme',
      repo: 'demo',
      targetYear: 2027,
      publisher,
    });

    expect(result.updated).toBe(true);
    expect(result.prNumber).toBe(7);
    expect(result.prUrl).toBe('https://github.com/acme/demo/pull/7');
    expect(publish).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: 'pr',
        branchName: 'yearguard/update-year-2027',
        labels: ['automated'],
        files: [
          { path: 'LICENSE', content: 'Copyright (c) 2027 Acme\n' },
          { path: 'README.md', content: '# App\nCopyright (c) 2027 Acme\n' },
        ],
      }),
    );
  });

  it('does not open a PR for historical notices alone', async () => {
    const dir = await createTempRepo({
      'CHANGELOG.md': 'Copyright 2020 Archived\n',
      'README.md': '# App\n## Changelog\n### v1\n- Fixed Copyright 2023-2026 in docs.\n',
      LICENSE: 'Copyright 2023-2027 Acme\n',
    });
    const publish = vi.fn();
    const result = await runAction({
      workspaceDir: dir,
      owner: 'acme',
      repo: 'demo',
      targetYear: 2027,
      publisher: { publish },
    });

    expect(result.filesChecked).toBe(2);
    expect(result.filesChanged).toEqual([]);
    expect(publish).not.toHaveBeenCalled();
  });

  it('returns updated: false when repo is already up to date', async () => {
    const dir = await createTempRepo({
      LICENSE: 'Copyright (c) 2026-2027 Acme\n',
    });

    const publish = vi.fn();
    const result = await runAction({
      workspaceDir: dir,
      owner: 'acme',
      repo: 'demo',
      targetYear: 2027,
      publisher: { publish },
    });

    expect(result.updated).toBe(false);
    expect(result.filesChanged).toEqual([]);
    expect(publish).not.toHaveBeenCalled();
  });
});
