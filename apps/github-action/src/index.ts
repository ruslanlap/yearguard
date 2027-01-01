import * as core from '@actions/core';
import * as github from '@actions/github';
import type { UpdateMode, YearFormat } from '@yearguard/core';
import {
  runAction,
  type GitHubActionPublisher,
  type PublishInput,
  type PublishResult,
} from './runner.js';

function createOctokitPublisher(token: string): GitHubActionPublisher {
  const octokit = github.getOctokit(token);

  return {
    async publish(input: PublishInput): Promise<PublishResult> {
      const repoRes = await octokit.rest.repos.get({
        owner: input.owner,
        repo: input.repo,
      });
      const defaultBranch = repoRes.data.default_branch;

      const refRes = await octokit.rest.git.getRef({
        owner: input.owner,
        repo: input.repo,
        ref: `heads/${defaultBranch}`,
      });
      const headOid = refRes.data.object.sha;

      const commitRes = await octokit.rest.git.getCommit({
        owner: input.owner,
        repo: input.repo,
        commit_sha: headOid,
      });
      const baseTreeOid = commitRes.data.tree.sha;

      const treeEntries: { path: string; mode: '100644'; type: 'blob'; sha: string }[] = [];
      const newFileShas = new Map<string, string>();
      for (const file of input.files) {
        const blob = await octokit.rest.git.createBlob({
          owner: input.owner,
          repo: input.repo,
          content: Buffer.from(file.content, 'utf8').toString('base64'),
          encoding: 'base64',
        });
        newFileShas.set(file.path, blob.data.sha);
        treeEntries.push({
          path: file.path,
          mode: '100644',
          type: 'blob',
          sha: blob.data.sha,
        });
      }

      const tree = await octokit.rest.git.createTree({
        owner: input.owner,
        repo: input.repo,
        base_tree: baseTreeOid,
        tree: treeEntries,
      });

      const commit = await octokit.rest.git.createCommit({
        owner: input.owner,
        repo: input.repo,
        message: input.commitMessage,
        tree: tree.data.sha,
        parents: [headOid],
      });
      const commitSha = commit.data.sha;

      if (input.mode === 'commit' || input.mode === 'auto') {
        try {
          await octokit.rest.git.updateRef({
            owner: input.owner,
            repo: input.repo,
            ref: `heads/${defaultBranch}`,
            sha: commitSha,
            force: false,
          });
          return { action: 'committed', commitSha };
        } catch (error) {
          const status = (error as { status?: number })?.status;
          if (input.mode === 'commit' || (status !== 403 && status !== 422)) {
            throw error;
          }
          core.info('Default branch is protected; falling back to creating a Pull Request.');
        }
      }

      const existingPrs = await octokit.rest.pulls.list({
        owner: input.owner,
        repo: input.repo,
        head: `${input.owner}:${input.branchName}`,
        state: 'open',
        per_page: 1,
      });
      const existingPr = existingPrs.data[0];

      if (existingPr) {
        let identical = true;
        for (const file of input.files) {
          try {
            const contentRes = await octokit.rest.repos.getContent({
              owner: input.owner,
              repo: input.repo,
              path: file.path,
              ref: input.branchName,
            });
            const existingSha = !Array.isArray(contentRes.data) ? contentRes.data.sha : undefined;
            if (existingSha !== newFileShas.get(file.path)) {
              identical = false;
              break;
            }
          } catch {
            identical = false;
            break;
          }
        }

        if (identical) {
          return {
            action: 'pr_unchanged',
            prNumber: existingPr.number,
            prUrl: existingPr.html_url,
          };
        }

        await octokit.rest.git.updateRef({
          owner: input.owner,
          repo: input.repo,
          ref: `heads/${input.branchName}`,
          sha: commitSha,
          force: true,
        });
        await octokit.rest.pulls.update({
          owner: input.owner,
          repo: input.repo,
          pull_number: existingPr.number,
          title: input.prTitle,
          body: input.prBody,
        });

        return {
          action: 'pr_opened',
          commitSha,
          prNumber: existingPr.number,
          prUrl: existingPr.html_url,
        };
      }

      try {
        await octokit.rest.git.createRef({
          owner: input.owner,
          repo: input.repo,
          ref: `refs/heads/${input.branchName}`,
          sha: commitSha,
        });
      } catch (error) {
        const status = (error as { status?: number })?.status;
        if (status === 422) {
          await octokit.rest.git.updateRef({
            owner: input.owner,
            repo: input.repo,
            ref: `heads/${input.branchName}`,
            sha: commitSha,
            force: true,
          });
        } else {
          throw error;
        }
      }

      const pr = await octokit.rest.pulls.create({
        owner: input.owner,
        repo: input.repo,
        title: input.prTitle,
        body: input.prBody,
        head: input.branchName,
        base: defaultBranch,
        draft: input.draft,
      });

      if (input.labels.length > 0) {
        try {
          await octokit.rest.issues.addLabels({
            owner: input.owner,
            repo: input.repo,
            issue_number: pr.data.number,
            labels: input.labels,
          });
        } catch (labelErr) {
          core.warning(`Could not add labels: ${String(labelErr)}`);
        }
      }

      return {
        action: 'pr_opened',
        commitSha,
        prNumber: pr.data.number,
        prUrl: pr.data.html_url,
      };
    },
  };
}

function parseOptionalMode(value: string): UpdateMode | undefined {
  const v = value.trim().toLowerCase();
  if (!v) return undefined;
  if (v === 'pr' || v === 'commit' || v === 'auto') return v;
  throw new Error(`Invalid mode input: "${value}". Expected pr, commit, or auto.`);
}

function parseOptionalYearFormat(value: string): YearFormat | undefined {
  const v = value.trim().toLowerCase();
  if (!v) return undefined;
  if (v === 'range' || v === 'replace') return v;
  throw new Error(`Invalid year-format input: "${value}". Expected range or replace.`);
}

function parseList(value: string): string[] | undefined {
  const items = value
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);
  return items.length > 0 ? items : undefined;
}

async function main(): Promise<void> {
  const token = core.getInput('token') || process.env.GITHUB_TOKEN || '';
  const dryRun = core.getInput('dry-run').toLowerCase() === 'true';
  const targetYearRaw = core.getInput('target-year').trim();
  const targetYear =
    targetYearRaw && targetYearRaw !== 'auto'
      ? Number.parseInt(targetYearRaw, 10)
      : undefined;

  if (targetYear !== undefined && (!Number.isInteger(targetYear) || targetYear < 1970 || targetYear > 2999)) {
    throw new Error(`Invalid target-year input: "${targetYearRaw}".`);
  }

  const workspaceDir = process.env.GITHUB_WORKSPACE || process.cwd();
  const { owner, repo } = github.context.repo;

  const publisher = !dryRun && token ? createOctokitPublisher(token) : undefined;
  if (!dryRun && !token) {
    throw new Error('Missing GitHub token. Pass the `token` input or set GITHUB_TOKEN.');
  }

  const result = await runAction({
    workspaceDir,
    owner,
    repo,
    configPath: core.getInput('config-path').trim() || undefined,
    mode: parseOptionalMode(core.getInput('mode')),
    targetYear,
    yearFormat: parseOptionalYearFormat(core.getInput('year-format')),
    files: parseList(core.getInput('files')),
    prTitle: core.getInput('pr-title').trim() || undefined,
    prLabels: parseList(core.getInput('pr-labels')),
    commitMessage: core.getInput('commit-message').trim() || undefined,
    dryRun,
    writeLocalFiles: dryRun ? false : false,
    publisher,
  });

  core.setOutput('updated', String(result.updated));
  core.setOutput('files-changed', result.filesChanged.join(','));
  core.setOutput('files-changed-count', String(result.filesChanged.length));
  core.setOutput('target-year', String(result.targetYear));
  if (result.prNumber !== undefined) {
    core.setOutput('pr-number', String(result.prNumber));
  }
  if (result.prUrl) {
    core.setOutput('pr-url', result.prUrl);
  }
  if (result.commitSha) {
    core.setOutput('commit-sha', result.commitSha);
  }

  await core.summary.addRaw(result.summary).write();
}

main().catch((error) => {
  core.setFailed(error instanceof Error ? error.message : String(error));
});
