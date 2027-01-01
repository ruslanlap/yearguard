import {
  buildPrBody,
  matchesConfigFiles,
  needsRecursiveTree,
  parseConfigYaml,
  renderTemplate,
  resolveConfig,
  resolveTargetYear,
  updateCopyrightText,
  type FileUpdateResult,
  type PartialYearGuardConfig,
} from '@yearguard/core';
import type { Redis } from 'ioredis';
import type { InstallationClients } from './auth.js';

const MAX_BLOB_BYTES = 512 * 1024;
const BLOB_BATCH_SIZE = 25;
const ORG_CONFIG_TTL_SECONDS = 900; // 15 minutes

export interface TreeEntry {
  path: string;
  oid: string;
  type: 'blob' | 'tree';
}

export interface RepoBootstrapData {
  isArchived: boolean;
  isFork: boolean;
  defaultBranch: string;
  headOid: string;
  rootTreeOid: string;
  rootEntries: TreeEntry[];
  repoConfigYaml?: string;
  orgConfigYaml?: string;
}

export interface BlobData {
  text: string | null;
  byteSize: number;
  isBinary: boolean;
}

export interface OpenPullRequest {
  number: number;
  url: string;
  nodeId: string;
  headSha: string;
  title: string;
  body: string;
}

export interface GitHubRepoClient {
  getBootstrap(owner: string, name: string, includeOrgConfig: boolean): Promise<RepoBootstrapData | null>;
  getRecursiveTree(owner: string, name: string, treeOid: string): Promise<TreeEntry[]>;
  getBlobsByOid(owner: string, name: string, oids: readonly string[]): Promise<Record<string, BlobData>>;
  getBranchFileOids(
    owner: string,
    name: string,
    branchName: string,
    filePaths: readonly string[],
  ): Promise<Record<string, string | null>>;
  createCommit(input: {
    owner: string;
    name: string;
    baseTreeOid: string;
    parentCommitOid: string;
    message: string;
    files: readonly { path: string; content: string }[];
  }): Promise<{ commitSha: string; fileOids: Record<string, string> }>;
  updateRef(owner: string, name: string, branchName: string, sha: string, force: boolean): Promise<void>;
  createRef(owner: string, name: string, branchName: string, sha: string): Promise<void>;
  findOpenPr(owner: string, name: string, headBranch: string): Promise<OpenPullRequest | null>;
  createPr(input: {
    owner: string;
    name: string;
    title: string;
    body: string;
    head: string;
    base: string;
    draft: boolean;
  }): Promise<{ number: number; url: string; nodeId: string }>;
  updatePr(input: {
    owner: string;
    name: string;
    prNumber: number;
    title: string;
    body: string;
  }): Promise<void>;
  addLabels(owner: string, name: string, issueNumber: number, labels: readonly string[]): Promise<void>;
  enableAutoMerge(prNodeId: string): Promise<void>;
}

export interface OrgConfigCache {
  get(owner: string): Promise<string | null | undefined>;
  set(owner: string, yaml: string | null): Promise<void>;
}

export function createRedisOrgConfigCache(redis: Redis): OrgConfigCache {
  const MISSING_SENTINEL = '__YEARGUARD_NO_CONFIG__';
  const keyFor = (owner: string) => `yg:orgcfg:${owner.toLowerCase()}`;

  return {
    async get(owner) {
      const value = await redis.get(keyFor(owner));
      if (value === null) {
        return undefined;
      }
      return value === MISSING_SENTINEL ? null : value;
    },
    async set(owner, yaml) {
      await redis.set(
        keyFor(owner),
        yaml ?? MISSING_SENTINEL,
        'EX',
        ORG_CONFIG_TTL_SECONDS,
      );
    },
  };
}

interface BootstrapQueryResponse {
  repository: {
    isArchived: boolean;
    isFork: boolean;
    defaultBranchRef: {
      name: string;
      target: {
        oid: string;
        tree: {
          oid: string;
          entries: { name: string; type: string; oid: string }[] | null;
        };
      };
    } | null;
    cfg1: { text?: string | null } | null;
    cfg2: { text?: string | null } | null;
  } | null;
  orgRepo?: {
    cfg1: { text?: string | null } | null;
    cfg2: { text?: string | null } | null;
  } | null;
}

function isBranchProtectionError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }
  const status = (error as { status?: number }).status;
  return status === 403 || status === 422;
}

export function createOctokitRepoClient(clients: InstallationClients): GitHubRepoClient {
  const { octokit, graphql } = clients;

  return {
    async getBootstrap(owner, name, includeOrgConfig) {
      const orgFragment = includeOrgConfig
        ? `orgRepo: repository(owner: $owner, name: ".github") {
             cfg1: object(expression: "HEAD:.github/yearguard.yml") {
               ... on Blob { text }
             }
             cfg2: object(expression: "HEAD:yearguard.yml") {
               ... on Blob { text }
             }
           }`
        : '';

      const query = `
        query YearGuardBootstrap($owner: String!, $name: String!) {
          repository(owner: $owner, name: $name) {
            isArchived
            isFork
            defaultBranchRef {
              name
              target {
                ... on Commit {
                  oid
                  tree {
                    oid
                    entries {
                      name
                      type
                      oid
                    }
                  }
                }
              }
            }
            cfg1: object(expression: "HEAD:.github/yearguard.yml") {
              ... on Blob { text }
            }
            cfg2: object(expression: "HEAD:.yearguard.yml") {
              ... on Blob { text }
            }
          }
          ${orgFragment}
        }
      `;

      let data: BootstrapQueryResponse;
      try {
        data = await graphql<BootstrapQueryResponse>(query, { owner, name });
      } catch (error) {
        const gqlErr = error as {
          data?: BootstrapQueryResponse;
          errors?: { path?: unknown[]; type?: string }[];
        };
        if (
          includeOrgConfig &&
          gqlErr?.data?.repository !== undefined &&
          Array.isArray(gqlErr.errors) &&
          gqlErr.errors.length > 0 &&
          gqlErr.errors.every((e) => e.path?.[0] === 'orgRepo')
        ) {
          data = gqlErr.data;
        } else {
          throw error;
        }
      }

      const repo = data.repository;
      if (!repo || !repo.defaultBranchRef) {
        return null;
      }

      const entries: TreeEntry[] = (repo.defaultBranchRef.target.tree.entries ?? [])
        .filter((e) => e.type === 'blob' || e.type === 'tree')
        .map((e) => ({
          path: e.name,
          oid: e.oid,
          type: e.type === 'tree' ? 'tree' : 'blob',
        }));

      return {
        isArchived: repo.isArchived,
        isFork: repo.isFork,
        defaultBranch: repo.defaultBranchRef.name,
        headOid: repo.defaultBranchRef.target.oid,
        rootTreeOid: repo.defaultBranchRef.target.tree.oid,
        rootEntries: entries,
        repoConfigYaml: repo.cfg1?.text ?? repo.cfg2?.text ?? undefined,
        orgConfigYaml: data.orgRepo?.cfg1?.text ?? data.orgRepo?.cfg2?.text ?? undefined,
      };
    },

    async getRecursiveTree(owner, name, treeOid) {
      const response = await octokit.git.getTree({
        owner,
        repo: name,
        tree_sha: treeOid,
        recursive: '1',
      });

      return (response.data.tree ?? [])
        .filter((item) => item.path && item.sha && (item.type === 'blob' || item.type === 'tree'))
        .map((item) => ({
          path: item.path!,
          oid: item.sha!,
          type: item.type === 'tree' ? 'tree' : 'blob',
        }));
    },

    async getBlobsByOid(owner, name, oids) {
      const results: Record<string, BlobData> = {};

      for (let i = 0; i < oids.length; i += BLOB_BATCH_SIZE) {
        const chunk = oids.slice(i, i + BLOB_BATCH_SIZE);
        const aliases = chunk
          .map(
            (oid, idx) =>
              `f${idx}: object(oid: "${oid}") { ... on Blob { text byteSize isBinary } }`,
          )
          .join('\n');

        const query = `
          query YearGuardBlobs($owner: String!, $name: String!) {
            repository(owner: $owner, name: $name) {
              ${aliases}
            }
          }
        `;

        const data = await graphql<{
          repository: Record<string, { text?: string | null; byteSize?: number; isBinary?: boolean } | null> | null;
        }>(query, { owner, name });

        chunk.forEach((oid, idx) => {
          const blob = data.repository?.[`f${idx}`];
          if (!blob) {
            return;
          }
          results[oid] = {
            text: blob.text ?? null,
            byteSize: blob.byteSize ?? 0,
            isBinary: Boolean(blob.isBinary),
          };
        });
      }

      return results;
    },

    async getBranchFileOids(owner, name, branchName, filePaths) {
      const results: Record<string, string | null> = {};
      if (filePaths.length === 0) {
        return results;
      }

      const aliases = filePaths
        .map((filePath, idx) => {
          const expr = JSON.stringify(`${branchName}:${filePath}`);
          return `p${idx}: object(expression: ${expr}) { oid }`;
        })
        .join('\n');

      const query = `
        query YearGuardBranchFiles($owner: String!, $name: String!) {
          repository(owner: $owner, name: $name) {
            ${aliases}
          }
        }
      `;

      const data = await graphql<{
        repository: Record<string, { oid?: string } | null> | null;
      }>(query, { owner, name });

      filePaths.forEach((filePath, idx) => {
        results[filePath] = data.repository?.[`p${idx}`]?.oid ?? null;
      });
      return results;
    },

    async createCommit(input) {
      const treeEntries: { path: string; mode: '100644'; type: 'blob'; sha: string }[] = [];
      const fileOids: Record<string, string> = {};

      for (const file of input.files) {
        const blob = await octokit.git.createBlob({
          owner: input.owner,
          repo: input.name,
          content: Buffer.from(file.content, 'utf8').toString('base64'),
          encoding: 'base64',
        });
        fileOids[file.path] = blob.data.sha;
        treeEntries.push({
          path: file.path,
          mode: '100644',
          type: 'blob',
          sha: blob.data.sha,
        });
      }

      const tree = await octokit.git.createTree({
        owner: input.owner,
        repo: input.name,
        base_tree: input.baseTreeOid,
        tree: treeEntries,
      });

      const commit = await octokit.git.createCommit({
        owner: input.owner,
        repo: input.name,
        message: input.message,
        tree: tree.data.sha,
        parents: [input.parentCommitOid],
      });

      return { commitSha: commit.data.sha, fileOids };
    },

    async updateRef(owner, name, branchName, sha, force) {
      await octokit.git.updateRef({
        owner,
        repo: name,
        ref: `heads/${branchName}`,
        sha,
        force,
      });
    },

    async createRef(owner, name, branchName, sha) {
      await octokit.git.createRef({
        owner,
        repo: name,
        ref: `refs/heads/${branchName}`,
        sha,
      });
    },

    async findOpenPr(owner, name, headBranch) {
      const response = await octokit.pulls.list({
        owner,
        repo: name,
        head: `${owner}:${headBranch}`,
        state: 'open',
        per_page: 1,
      });
      const pr = response.data[0];
      if (!pr) {
        return null;
      }
      return {
        number: pr.number,
        url: pr.html_url,
        nodeId: pr.node_id,
        headSha: pr.head.sha,
        title: pr.title,
        body: pr.body ?? '',
      };
    },

    async createPr(input) {
      const response = await octokit.pulls.create({
        owner: input.owner,
        repo: input.name,
        title: input.title,
        body: input.body,
        head: input.head,
        base: input.base,
        draft: input.draft,
      });
      return {
        number: response.data.number,
        url: response.data.html_url,
        nodeId: response.data.node_id,
      };
    },

    async updatePr(input) {
      await octokit.pulls.update({
        owner: input.owner,
        repo: input.name,
        pull_number: input.prNumber,
        title: input.title,
        body: input.body,
      });
    },

    async addLabels(owner, name, issueNumber, labels) {
      await octokit.issues.addLabels({
        owner,
        repo: name,
        issue_number: issueNumber,
        labels: [...labels],
      });
    },

    async enableAutoMerge(prNodeId) {
      await graphql(
        `
        mutation YearGuardAutoMerge($pullRequestId: ID!) {
          enablePullRequestAutoMerge(input: { pullRequestId: $pullRequestId, mergeMethod: SQUASH }) {
            pullRequest { id }
          }
        }
        `,
        { pullRequestId: prNodeId },
      );
    },
  };
}

export interface ScanRepositoryInput {
  owner: string;
  name: string;
  targetYear?: number;
  isArchived?: boolean;
  dryRun?: boolean;
  client: GitHubRepoClient;
  orgConfigCache?: OrgConfigCache;
}

export interface ScanRepositoryOutcome {
  status: 'up_to_date' | 'skipped' | 'dry_run' | 'committed' | 'pr_opened' | 'pr_unchanged';
  reason?: string;
  targetYear: number;
  filesChecked: number;
  filesChanged: number;
  prNumber?: number;
  prUrl?: string;
  commitSha?: string;
  changes: FileUpdateResult[];
}

function safeParseConfig(yaml: string | null | undefined): PartialYearGuardConfig | undefined {
  if (!yaml) {
    return undefined;
  }
  return parseConfigYaml(yaml);
}

export async function scanAndUpdateRepository(
  input: ScanRepositoryInput,
): Promise<ScanRepositoryOutcome> {
  const defaultYear = input.targetYear ?? new Date().getUTCFullYear();

  if (input.isArchived) {
    return {
      status: 'skipped',
      reason: 'archived_repository',
      targetYear: defaultYear,
      filesChecked: 0,
      filesChanged: 0,
      changes: [],
    };
  }

  let cachedOrgYaml: string | null | undefined;
  if (input.orgConfigCache) {
    cachedOrgYaml = await input.orgConfigCache.get(input.owner);
  }

  const shouldFetchOrgConfig = cachedOrgYaml === undefined && input.name !== '.github';
  const bootstrap = await input.client.getBootstrap(
    input.owner,
    input.name,
    shouldFetchOrgConfig,
  );

  if (!bootstrap) {
    return {
      status: 'skipped',
      reason: 'empty_repository',
      targetYear: defaultYear,
      filesChecked: 0,
      filesChanged: 0,
      changes: [],
    };
  }

  let orgYaml = cachedOrgYaml ?? null;
  if (shouldFetchOrgConfig) {
    orgYaml = bootstrap.orgConfigYaml ?? null;
    if (input.orgConfigCache) {
      await input.orgConfigCache.set(input.owner, orgYaml);
    }
  }

  const config = resolveConfig(
    safeParseConfig(orgYaml),
    safeParseConfig(bootstrap.repoConfigYaml),
  );

  const targetYear =
    typeof config.targetYear === 'number'
      ? config.targetYear
      : input.targetYear ?? resolveTargetYear(config);

  if (!config.enabled) {
    return {
      status: 'skipped',
      reason: 'disabled_by_config',
      targetYear,
      filesChecked: 0,
      filesChanged: 0,
      changes: [],
    };
  }

  if (config.schedule.skipArchived && bootstrap.isArchived) {
    return {
      status: 'skipped',
      reason: 'archived_repository',
      targetYear,
      filesChecked: 0,
      filesChanged: 0,
      changes: [],
    };
  }

  if (config.schedule.skipForks && bootstrap.isFork) {
    return {
      status: 'skipped',
      reason: 'fork_repository',
      targetYear,
      filesChecked: 0,
      filesChanged: 0,
      changes: [],
    };
  }

  const treeEntries = needsRecursiveTree(config)
    ? await input.client.getRecursiveTree(input.owner, input.name, bootstrap.rootTreeOid)
    : bootstrap.rootEntries;

  const candidates = treeEntries.filter(
    (entry) => entry.type === 'blob' && matchesConfigFiles(entry.path, config),
  );

  if (candidates.length === 0) {
    return {
      status: 'up_to_date',
      targetYear,
      filesChecked: 0,
      filesChanged: 0,
      changes: [],
    };
  }

  const blobs = await input.client.getBlobsByOid(
    input.owner,
    input.name,
    [...new Set(candidates.map((c) => c.oid))],
  );

  const results: FileUpdateResult[] = [];
  for (const entry of candidates) {
    const blob = blobs[entry.oid];
    if (!blob || blob.isBinary || blob.text === null || blob.byteSize > MAX_BLOB_BYTES) {
      continue;
    }

    const updated = updateCopyrightText(blob.text, {
      filePath: entry.path,
      targetYear,
      yearFormat: config.yearFormat,
      rangeSeparator: config.rangeSeparator,
      holders: config.holders,
      excludeHolders: config.excludeHolders,
      protectLicensePreambles: config.protectLicensePreambles,
    });
    results.push(updated);
  }

  const changedResults = results.filter((r) => r.changed);
  if (changedResults.length === 0) {
    return {
      status: 'up_to_date',
      targetYear,
      filesChecked: results.length,
      filesChanged: 0,
      changes: [],
    };
  }

  if (input.dryRun) {
    return {
      status: 'dry_run',
      targetYear,
      filesChecked: results.length,
      filesChanged: changedResults.length,
      changes: changedResults,
    };
  }

  const repoFullName = `${input.owner}/${input.name}`;
  const commitMessage = renderTemplate(config.pr.commitMessage, {
    year: targetYear,
    repo: repoFullName,
    count: changedResults.length,
  });
  const prTitle = renderTemplate(config.pr.title, {
    year: targetYear,
    repo: repoFullName,
    count: changedResults.length,
  });
  const prBody = buildPrBody(changedResults, targetYear);
  const filesToCommit = changedResults.map((r) => ({
    path: r.filePath,
    content: r.updatedContent,
  }));

  const { commitSha, fileOids } = await input.client.createCommit({
    owner: input.owner,
    name: input.name,
    baseTreeOid: bootstrap.rootTreeOid,
    parentCommitOid: bootstrap.headOid,
    message: commitMessage,
    files: filesToCommit,
  });

  if (config.mode === 'commit' || config.mode === 'auto') {
    try {
      await input.client.updateRef(
        input.owner,
        input.name,
        bootstrap.defaultBranch,
        commitSha,
        false,
      );
      return {
        status: 'committed',
        targetYear,
        filesChecked: results.length,
        filesChanged: changedResults.length,
        commitSha,
        changes: changedResults,
      };
    } catch (error) {
      if (config.mode === 'commit' || !isBranchProtectionError(error)) {
        throw error;
      }
      // Fall through to PR creation for auto mode when default branch is protected.
    }
  }

  const branchName = `${config.pr.branchPrefix}${targetYear}`;
  const existingPr = await input.client.findOpenPr(input.owner, input.name, branchName);

  if (existingPr) {
    const existingOids = await input.client.getBranchFileOids(
      input.owner,
      input.name,
      branchName,
      filesToCommit.map((f) => f.path),
    );
    const alreadyMatches = filesToCommit.every(
      (file) => existingOids[file.path] === fileOids[file.path],
    );

    if (alreadyMatches) {
      return {
        status: 'pr_unchanged',
        targetYear,
        filesChecked: results.length,
        filesChanged: changedResults.length,
        prNumber: existingPr.number,
        prUrl: existingPr.url,
        changes: changedResults,
      };
    }

    await input.client.updateRef(input.owner, input.name, branchName, commitSha, true);
    if (existingPr.title !== prTitle || existingPr.body !== prBody) {
      await input.client.updatePr({
        owner: input.owner,
        name: input.name,
        prNumber: existingPr.number,
        title: prTitle,
        body: prBody,
      });
    }

    return {
      status: 'pr_opened',
      targetYear,
      filesChecked: results.length,
      filesChanged: changedResults.length,
      prNumber: existingPr.number,
      prUrl: existingPr.url,
      commitSha,
      changes: changedResults,
    };
  }

  try {
    await input.client.createRef(input.owner, input.name, branchName, commitSha);
  } catch (error) {
    const status = (error as { status?: number })?.status;
    if (status === 422) {
      await input.client.updateRef(input.owner, input.name, branchName, commitSha, true);
    } else {
      throw error;
    }
  }

  const pr = await input.client.createPr({
    owner: input.owner,
    name: input.name,
    title: prTitle,
    body: prBody,
    head: branchName,
    base: bootstrap.defaultBranch,
    draft: config.pr.draft,
  });

  if (config.pr.labels.length > 0) {
    try {
      await input.client.addLabels(input.owner, input.name, pr.number, config.pr.labels);
    } catch {
      // Labels are best-effort so missing permissions/limits never fail the PR.
    }
  }

  if (config.pr.autoMerge && !config.pr.draft) {
    try {
      await input.client.enableAutoMerge(pr.nodeId);
    } catch {
      // Auto-merge may be disabled at the repository level.
    }
  }

  return {
    status: 'pr_opened',
    targetYear,
    filesChecked: results.length,
    filesChanged: changedResults.length,
    prNumber: pr.number,
    prUrl: pr.url,
    commitSha,
    changes: changedResults,
  };
}
