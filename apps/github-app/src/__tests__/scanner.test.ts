import { describe, expect, it, vi } from 'vitest';
import {
  createOctokitRepoClient,
  scanAndUpdateRepository,
  type GitHubRepoClient,
  type OrgConfigCache,
} from '../github/scanner.js';
import type { InstallationClients } from '../github/auth.js';

function createMockClient(overrides: Partial<GitHubRepoClient> = {}): GitHubRepoClient {
  return {
    getBootstrap: vi.fn().mockResolvedValue({
      isArchived: false,
      isFork: false,
      defaultBranch: 'main',
      headOid: 'head-sha',
      rootTreeOid: 'tree-sha',
      rootEntries: [
        { path: 'LICENSE', oid: 'oid-license', type: 'blob' },
        { path: 'README.md', oid: 'oid-readme', type: 'blob' },
      ],
    }),
    getRecursiveTree: vi.fn().mockResolvedValue([]),
    getBlobsByOid: vi.fn().mockResolvedValue({
      'oid-license': { text: 'Copyright (c) 2026 Acme\n', byteSize: 24, isBinary: false },
      'oid-readme': { text: '# App\n© 2026 Acme\n', byteSize: 18, isBinary: false },
    }),
    getBranchFileOids: vi.fn().mockResolvedValue({}),
    createCommit: vi.fn().mockResolvedValue({
      commitSha: 'new-commit-sha',
      fileOids: { LICENSE: 'new-oid-1', 'README.md': 'new-oid-2' },
    }),
    updateRef: vi.fn().mockResolvedValue(undefined),
    createRef: vi.fn().mockResolvedValue(undefined),
    findOpenPr: vi.fn().mockResolvedValue(null),
    createPr: vi.fn().mockResolvedValue({
      number: 12,
      url: 'https://github.com/acme/app/pull/12',
      nodeId: 'PR_node',
    }),
    updatePr: vi.fn().mockResolvedValue(undefined),
    addLabels: vi.fn().mockResolvedValue(undefined),
    enableAutoMerge: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

describe('scanAndUpdateRepository', () => {
  it('short-circuits with zero writes when files are already up to date', async () => {
    const client = createMockClient({
      getBlobsByOid: vi.fn().mockResolvedValue({
        'oid-license': { text: 'Copyright (c) 2026-2027 Acme\n', byteSize: 29, isBinary: false },
        'oid-readme': { text: '# App\n', byteSize: 6, isBinary: false },
      }),
    });

    const outcome = await scanAndUpdateRepository({
      owner: 'acme',
      name: 'app',
      targetYear: 2027,
      client,
    });

    expect(outcome.status).toBe('up_to_date');
    expect(outcome.filesChecked).toBe(2);
    expect(client.createCommit).not.toHaveBeenCalled();
  });

  it('skips empty, archived, and fork repositories', async () => {
    const archived = await scanAndUpdateRepository({
      owner: 'acme',
      name: 'old',
      targetYear: 2027,
      isArchived: true,
      client: createMockClient(),
    });
    expect(archived).toMatchObject({ status: 'skipped', reason: 'archived_repository' });

    const empty = await scanAndUpdateRepository({
      owner: 'acme',
      name: 'empty',
      targetYear: 2027,
      client: createMockClient({ getBootstrap: vi.fn().mockResolvedValue(null) }),
    });
    expect(empty).toMatchObject({ status: 'skipped', reason: 'empty_repository' });

    const fork = await scanAndUpdateRepository({
      owner: 'acme',
      name: 'fork',
      targetYear: 2027,
      client: createMockClient({
        getBootstrap: vi.fn().mockResolvedValue({
          isArchived: false,
          isFork: true,
          defaultBranch: 'main',
          headOid: 'h',
          rootTreeOid: 't',
          rootEntries: [],
        }),
      }),
    });
    expect(fork).toMatchObject({ status: 'skipped', reason: 'fork_repository' });
  });

  it('opens a single PR with an atomic multi-file commit by default', async () => {
    const cacheStore = new Map<string, string | null>();
    const orgConfigCache: OrgConfigCache = {
      get: vi.fn(async (owner) => cacheStore.get(owner)),
      set: vi.fn(async (owner, yaml) => {
        cacheStore.set(owner, yaml);
      }),
    };
    const client = createMockClient();

    const outcome = await scanAndUpdateRepository({
      owner: 'acme',
      name: 'app',
      targetYear: 2027,
      client,
      orgConfigCache,
    });

    expect(outcome.status).toBe('pr_opened');
    expect(outcome.prNumber).toBe(12);
    expect(outcome.filesChanged).toBe(2);
    expect(client.createCommit).toHaveBeenCalledTimes(1);
    expect(client.createRef).toHaveBeenCalledWith('acme', 'app', 'yearguard/update-year-2027', 'new-commit-sha');
    expect(client.createPr).toHaveBeenCalledTimes(1);
    expect(client.addLabels).toHaveBeenCalledWith('acme', 'app', 12, ['maintenance', 'yearguard']);
    expect(orgConfigCache.set).toHaveBeenCalledWith('acme', null);
  });

  it('skips force-pushing when an open PR already has identical blob OIDs', async () => {
    const client = createMockClient({
      findOpenPr: vi.fn().mockResolvedValue({
        number: 5,
        url: 'https://github.com/acme/app/pull/5',
        nodeId: 'PR_5',
        headSha: 'old',
        title: 'chore(license): update copyright year to 2027',
        body: 'body',
      }),
      getBranchFileOids: vi.fn().mockResolvedValue({
        LICENSE: 'new-oid-1',
        'README.md': 'new-oid-2',
      }),
    });

    const outcome = await scanAndUpdateRepository({
      owner: 'acme',
      name: 'app',
      targetYear: 2027,
      client,
    });

    expect(outcome.status).toBe('pr_unchanged');
    expect(outcome.prNumber).toBe(5);
    expect(client.updateRef).not.toHaveBeenCalled();
  });

  it('inherits org config and falls back from auto commit mode to PR on 422 branch protection', async () => {
    const client = createMockClient({
      getBootstrap: vi.fn().mockResolvedValue({
        isArchived: false,
        isFork: false,
        defaultBranch: 'main',
        headOid: 'head-sha',
        rootTreeOid: 'tree-sha',
        rootEntries: [{ path: 'LICENSE', oid: 'oid-license', type: 'blob' }],
        orgConfigYaml: 'mode: auto\nyearFormat: replace\n',
      }),
      updateRef: vi.fn().mockRejectedValueOnce({ status: 422, message: 'Protected branch' }),
    });

    const outcome = await scanAndUpdateRepository({
      owner: 'acme',
      name: 'protected',
      targetYear: 2027,
      client,
    });

    expect(outcome.status).toBe('pr_opened');
    expect(client.updateRef).toHaveBeenCalledWith('acme', 'protected', 'main', 'new-commit-sha', false);
    expect(client.createCommit).toHaveBeenCalledWith(
      expect.objectContaining({
        files: [{ path: 'LICENSE', content: 'Copyright (c) 2027 Acme\n' }],
      }),
    );
    expect(client.createPr).toHaveBeenCalledTimes(1);
  });

  it('supports dryRun without creating commits or PRs', async () => {
    const client = createMockClient();
    const outcome = await scanAndUpdateRepository({
      owner: 'acme',
      name: 'app',
      targetYear: 2027,
      dryRun: true,
      client,
    });

    expect(outcome.status).toBe('dry_run');
    expect(outcome.filesChanged).toBe(2);
    expect(client.createCommit).not.toHaveBeenCalled();
    expect(client.createPr).not.toHaveBeenCalled();
  });
});

describe('createOctokitRepoClient.getBootstrap', () => {
  it('ignores partial GraphQL NOT_FOUND errors scoped strictly to orgRepo', async () => {
    const partialError = Object.assign(new Error('Could not resolve to a Repository with the name \'ruslanlap/.github\'.'), {
      data: {
        repository: {
          isArchived: false,
          isFork: false,
          defaultBranchRef: {
            name: 'main',
            target: {
              oid: 'head-oid',
              tree: {
                oid: 'tree-oid',
                entries: [{ name: 'LICENSE', type: 'blob', oid: 'lic-oid' }],
              },
            },
          },
          cfg1: null,
          cfg2: null,
        },
        orgRepo: null,
      },
      errors: [{ type: 'NOT_FOUND', path: ['orgRepo'] }],
    });

    const graphqlMock = vi.fn().mockRejectedValueOnce(partialError);
    const client = createOctokitRepoClient({
      octokit: {} as InstallationClients['octokit'],
      graphql: graphqlMock as unknown as InstallationClients['graphql'],
    });

    const result = await client.getBootstrap('ruslanlap', 'demo', true);
    expect(result).toEqual({
      isArchived: false,
      isFork: false,
      defaultBranch: 'main',
      headOid: 'head-oid',
      rootTreeOid: 'tree-oid',
      rootEntries: [{ path: 'LICENSE', oid: 'lic-oid', type: 'blob' }],
      repoConfigYaml: undefined,
      orgConfigYaml: undefined,
    });
  });

  it('rethrows GraphQL errors that affect repository or any non-orgRepo path', async () => {
    const fatalError = Object.assign(new Error('Could not resolve repository'), {
      data: { repository: null, orgRepo: null },
      errors: [
        { type: 'NOT_FOUND', path: ['repository'] },
        { type: 'NOT_FOUND', path: ['orgRepo'] },
      ],
    });

    const graphqlMock = vi.fn().mockRejectedValueOnce(fatalError);
    const client = createOctokitRepoClient({
      octokit: {} as InstallationClients['octokit'],
      graphql: graphqlMock as unknown as InstallationClients['graphql'],
    });

    await expect(client.getBootstrap('ruslanlap', 'missing', true)).rejects.toThrow(
      'Could not resolve repository',
    );
  });
});
