import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { graphql as baseGraphql } from '@octokit/graphql';
import { Octokit } from '@octokit/rest';
import { parseRateLimitDelayMs } from '../github/rate-limit.js';
import {
  createOctokitRepoClient,
  scanAndUpdateRepository,
  type OrgConfigCache,
} from '../github/scanner.js';

interface CliArgs {
  owner?: string;
  year: number;
  apply: boolean;
  repos?: Set<string>;
  exclude?: Set<string>;
  publicOnly: boolean;
  concurrency: number;
  delayMs: number;
  out?: string;
}

const MAX_RATE_LIMIT_RETRIES = 3;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseCsvSet(value: string): Set<string> {
  return new Set(
    value
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );
}

function parseArgs(argv: readonly string[]): CliArgs {
  let owner: string | undefined;
  let year = new Date().getUTCFullYear();
  let apply = false;
  let repos: Set<string> | undefined;
  let exclude: Set<string> | undefined;
  let publicOnly = false;
  let concurrencyArg: number | undefined;
  let delayMsArg: number | undefined;
  let out: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];

    switch (arg) {
      case '--owner':
        if (!next) throw new Error('Missing value for --owner');
        owner = next;
        i += 1;
        break;
      case '--year': {
        if (!next) throw new Error('Missing value for --year');
        const parsed = Number.parseInt(next, 10);
        if (!Number.isInteger(parsed) || parsed < 1970 || parsed > 2999) {
          throw new Error(`Invalid --year value: ${next}`);
        }
        year = parsed;
        i += 1;
        break;
      }
      case '--apply':
        apply = true;
        break;
      case '--repo':
        if (!next) throw new Error('Missing value for --repo');
        repos = parseCsvSet(next);
        i += 1;
        break;
      case '--exclude':
        if (!next) throw new Error('Missing value for --exclude');
        exclude = parseCsvSet(next);
        i += 1;
        break;
      case '--public-only':
        publicOnly = true;
        break;
      case '--concurrency': {
        if (!next) throw new Error('Missing value for --concurrency');
        const parsed = Number.parseInt(next, 10);
        if (!Number.isInteger(parsed)) {
          throw new Error(`Invalid --concurrency value: ${next}`);
        }
        concurrencyArg = Math.min(Math.max(parsed, 1), 8);
        i += 1;
        break;
      }
      case '--delay-ms': {
        if (!next) throw new Error('Missing value for --delay-ms');
        const parsed = Number.parseInt(next, 10);
        if (!Number.isInteger(parsed) || parsed < 0 || parsed > 60_000) {
          throw new Error(`Invalid --delay-ms value: ${next}`);
        }
        delayMsArg = parsed;
        i += 1;
        break;
      }
      case '--out':
        if (!next) throw new Error('Missing value for --out');
        out = next;
        i += 1;
        break;
      default:
        throw new Error(`Unknown argument: ${arg}`);
    }
  }

  const concurrency = concurrencyArg ?? (apply ? 1 : 4);
  const delayMs = delayMsArg ?? (apply ? 1500 : 0);

  return { owner, year, apply, repos, exclude, publicOnly, concurrency, delayMs, out };
}

function resolveGitHubToken(): string {
  const envToken = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (envToken && envToken.trim().length > 0) {
    return envToken.trim();
  }

  try {
    const token = execFileSync('gh', ['auth', 'token'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    if (!token) {
      throw new Error('gh auth token returned empty output');
    }
    return token;
  } catch {
    throw new Error('Unable to resolve GitHub token from GITHUB_TOKEN, GH_TOKEN, or `gh auth token`.');
  }
}

function createInMemoryOrgConfigCache(): OrgConfigCache {
  const store = new Map<string, string | null>();
  return {
    async get(owner) {
      const key = owner.toLowerCase();
      return store.has(key) ? store.get(key) : undefined;
    },
    async set(owner, yaml) {
      store.set(owner.toLowerCase(), yaml);
    },
  };
}

interface ListedRepo {
  owner: string;
  name: string;
  fullName: string;
  isPrivate: boolean;
  isFork: boolean;
  isArchived: boolean;
}

async function listTargetRepositories(
  octokit: Octokit,
  args: CliArgs,
): Promise<{ targetOwner: string; repos: ListedRepo[]; excludedCount: number }> {
  const { data: authUser } = await octokit.users.getAuthenticated();
  const targetOwner = args.owner ?? authUser.login;

  const rawRepos: Array<{
    owner: { login: string };
    name: string;
    full_name: string;
    private: boolean;
    fork: boolean;
    archived?: boolean;
  }> = [];

  if (targetOwner.toLowerCase() === authUser.login.toLowerCase()) {
    for await (const page of octokit.paginate.iterator(
      octokit.repos.listForAuthenticatedUser,
      { affiliation: 'owner', per_page: 100, sort: 'full_name' },
    )) {
      for (const repo of page.data) {
        if (repo.owner.login.toLowerCase() === targetOwner.toLowerCase()) {
          rawRepos.push(repo);
        }
      }
    }
  } else {
    try {
      for await (const page of octokit.paginate.iterator(octokit.repos.listForOrg, {
        org: targetOwner,
        per_page: 100,
      })) {
        rawRepos.push(...page.data);
      }
    } catch (error) {
      const status = (error as { status?: number })?.status;
      if (status !== 404) {
        throw error;
      }
      for await (const page of octokit.paginate.iterator(octokit.repos.listForUser, {
        username: targetOwner,
        per_page: 100,
      })) {
        rawRepos.push(...page.data);
      }
    }
  }

  let repos: ListedRepo[] = rawRepos.map((repo) => ({
    owner: repo.owner.login,
    name: repo.name,
    fullName: repo.full_name,
    isPrivate: repo.private,
    isFork: repo.fork,
    isArchived: Boolean(repo.archived),
  }));

  if (args.publicOnly) {
    repos = repos.filter((r) => !r.isPrivate);
  }
  if (args.repos && args.repos.size > 0) {
    repos = repos.filter(
      (r) =>
        args.repos!.has(r.name.toLowerCase()) || args.repos!.has(r.fullName.toLowerCase()),
    );
  }

  let excludedCount = 0;
  if (args.exclude && args.exclude.size > 0) {
    const before = repos.length;
    repos = repos.filter(
      (r) =>
        !args.exclude!.has(r.name.toLowerCase()) && !args.exclude!.has(r.fullName.toLowerCase()),
    );
    excludedCount = before - repos.length;
  }

  repos.sort((a, b) => a.fullName.localeCompare(b.fullName));
  return { targetOwner, repos, excludedCount };
}

interface RepoScanEntry {
  fullName: string;
  isPrivate: boolean;
  status: 'up_to_date' | 'skipped' | 'dry_run' | 'committed' | 'pr_opened' | 'pr_unchanged' | 'error';
  reason?: string;
  filesChecked: number;
  filesChanged: number;
  prNumber?: number;
  prUrl?: string;
  commitSha?: string;
  error?: string;
  changes: Array<{
    filePath: string;
    lines: Array<{ lineNumber: number; before: string; after: string }>;
  }>;
}

async function runWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      const idx = nextIndex;
      nextIndex += 1;
      if (idx >= items.length) {
        return;
      }
      results[idx] = await worker(items[idx]!, idx);
    }
  });

  await Promise.all(runners);
  return results;
}

async function scanWithRateLimitRetry(
  repo: ListedRepo,
  args: CliArgs,
  client: ReturnType<typeof createOctokitRepoClient>,
  orgConfigCache: OrgConfigCache,
) {
  let attempt = 0;
  while (true) {
    try {
      return await scanAndUpdateRepository({
        owner: repo.owner,
        name: repo.name,
        targetYear: args.year,
        isArchived: repo.isArchived,
        dryRun: !args.apply,
        client,
        orgConfigCache,
      });
    } catch (error) {
      const retryDelayMs = parseRateLimitDelayMs(error);
      if (retryDelayMs !== null && attempt < MAX_RATE_LIMIT_RETRIES) {
        attempt += 1;
        console.warn(
          `[rate-limit] ${repo.fullName}: retrying attempt ${attempt}/${MAX_RATE_LIMIT_RETRIES} after ${retryDelayMs}ms`,
        );
        await sleep(retryDelayMs);
        continue;
      }
      throw error;
    }
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const token = resolveGitHubToken();

  const octokit = new Octokit({ auth: token });
  const graphql = baseGraphql.defaults({
    headers: {
      authorization: `token ${token}`,
    },
  });

  const client = createOctokitRepoClient({ octokit, graphql });
  const orgConfigCache = createInMemoryOrgConfigCache();

  const startedAt = Date.now();
  const { targetOwner, repos, excludedCount } = await listTargetRepositories(octokit, args);
  const dryRun = !args.apply;

  const entries = await runWithConcurrency(repos, args.concurrency, async (repo, index) => {
    try {
      const outcome = await scanWithRateLimitRetry(repo, args, client, orgConfigCache);

      if (args.delayMs > 0 && index < repos.length - 1) {
        await sleep(args.delayMs);
      }

      const entry: RepoScanEntry = {
        fullName: repo.fullName,
        isPrivate: repo.isPrivate,
        status: outcome.status,
        reason: outcome.reason,
        filesChecked: outcome.filesChecked,
        filesChanged: outcome.filesChanged,
        prNumber: outcome.prNumber,
        prUrl: outcome.prUrl,
        commitSha: outcome.commitSha,
        changes: outcome.changes.map((file) => ({
          filePath: file.filePath,
          lines: file.changes,
        })),
      };
      return entry;
    } catch (error) {
      return {
        fullName: repo.fullName,
        isPrivate: repo.isPrivate,
        status: 'error',
        filesChecked: 0,
        filesChanged: 0,
        error: error instanceof Error ? error.message : String(error),
        changes: [],
      } satisfies RepoScanEntry;
    }
  });

  const durationMs = Date.now() - startedAt;
  const counts: Record<string, number> = {
    dry_run: 0,
    up_to_date: 0,
    skipped: 0,
    committed: 0,
    pr_opened: 0,
    pr_unchanged: 0,
    error: 0,
  };
  const skippedByReason: Record<string, number> = {};

  for (const entry of entries) {
    counts[entry.status] = (counts[entry.status] ?? 0) + 1;
    if (entry.status === 'skipped') {
      const reason = entry.reason ?? 'unknown';
      skippedByReason[reason] = (skippedByReason[reason] ?? 0) + 1;
    }
  }

  const changedRepos = entries.filter((e) => e.changes.length > 0);
  const errorRepos = entries.filter((e) => e.status === 'error');

  const report = {
    owner: targetOwner,
    targetYear: args.year,
    dryRun,
    durationMs,
    excludedCount,
    totalRepos: entries.length,
    counts,
    skippedByReason,
    changedReposCount: changedRepos.length,
    changedRepos,
    errorRepos,
    entries,
  };

  if (args.out) {
    const outPath = path.resolve(args.out);
    await mkdir(path.dirname(outPath), { recursive: true });
    await writeFile(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  }

  console.log(`YearGuard account scan (${dryRun ? 'DRY RUN' : 'APPLY'})`);
  console.log(
    `Owner: ${targetOwner} | Target year: ${args.year} | Duration: ${(durationMs / 1000).toFixed(1)}s | Excluded: ${excludedCount}`,
  );
  console.log(`Total repos scanned: ${entries.length}`);
  console.log(
    `Counts: dry_run=${counts.dry_run}, up_to_date=${counts.up_to_date}, skipped=${counts.skipped}, committed=${counts.committed}, pr_opened=${counts.pr_opened}, pr_unchanged=${counts.pr_unchanged}, error=${counts.error}`,
  );
  if (Object.keys(skippedByReason).length > 0) {
    console.log(`Skipped reasons: ${JSON.stringify(skippedByReason)}`);
  }

  if (changedRepos.length > 0) {
    console.log(`\nRepositories with detected copyright updates (${changedRepos.length}):`);
    for (const repo of changedRepos) {
      const vis = repo.isPrivate ? 'private' : 'public';
      const metaParts = [vis, repo.status, `${repo.filesChanged} file(s)`];
      if (repo.prUrl) {
        metaParts.push(repo.prUrl);
      } else if (repo.commitSha) {
        metaParts.push(`commit ${repo.commitSha.slice(0, 7)}`);
      }
      console.log(`- ${repo.fullName} (${metaParts.join(', ')})`);
      for (const file of repo.changes) {
        for (const line of file.lines) {
          console.log(`    ${file.filePath}:${line.lineNumber}: ${line.before.trim()} -> ${line.after.trim()}`);
        }
      }
    }
  } else {
    console.log('\nNo repositories require copyright year updates.');
  }

  if (errorRepos.length > 0) {
    console.log(`\nErrors (${errorRepos.length}):`);
    for (const repo of errorRepos) {
      console.log(`- ${repo.fullName}: ${repo.error}`);
    }
  }

  if (args.out) {
    console.log(`\nFull JSON report written to: ${path.resolve(args.out)}`);
  }
}

main().catch((error) => {
  console.error('scan-account failed:', error instanceof Error ? error.message : String(error));
  process.exit(1);
});
