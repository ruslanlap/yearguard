import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  buildPrBody,
  buildStepSummary,
  matchesConfigFiles,
  matchesIgnorePatterns,
  normalizeRepoPath,
  parseConfigYaml,
  renderTemplate,
  resolveConfig,
  resolveTargetYear,
  updateCopyrightText,
  type FileUpdateResult,
  type PartialYearGuardConfig,
  type UpdateMode,
  type YearFormat,
} from '@yearguard/core';

const MAX_FILE_BYTES = 512 * 1024;

export interface PublishInput {
  owner: string;
  repo: string;
  mode: UpdateMode;
  targetYear: number;
  branchName: string;
  commitMessage: string;
  prTitle: string;
  prBody: string;
  labels: string[];
  draft: boolean;
  files: readonly { path: string; content: string }[];
}

export interface PublishResult {
  action: 'committed' | 'pr_opened' | 'pr_unchanged';
  commitSha?: string;
  prNumber?: number;
  prUrl?: string;
}

export interface GitHubActionPublisher {
  publish(input: PublishInput): Promise<PublishResult>;
}

export interface RunActionOptions {
  workspaceDir: string;
  owner: string;
  repo: string;
  configPath?: string;
  mode?: UpdateMode;
  targetYear?: number;
  yearFormat?: YearFormat;
  files?: string[];
  prTitle?: string;
  prLabels?: string[];
  commitMessage?: string;
  dryRun?: boolean;
  writeLocalFiles?: boolean;
  publisher?: GitHubActionPublisher;
}

export interface RunActionResult {
  updated: boolean;
  targetYear: number;
  filesChecked: number;
  filesChanged: string[];
  prNumber?: number;
  prUrl?: string;
  commitSha?: string;
  summary: string;
  results: FileUpdateResult[];
}

async function readOptionalFile(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return null;
    }
    throw error;
  }
}

async function walkWorkspaceFiles(
  rootDir: string,
  ignorePatterns: readonly string[],
): Promise<string[]> {
  const discovered: string[] = [];

  async function walk(currentDir: string): Promise<void> {
    const entries = await readdir(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name === '.git') {
        continue;
      }

      const fullPath = path.join(currentDir, entry.name);
      const relPath = normalizeRepoPath(path.relative(rootDir, fullPath));

      if (entry.isDirectory()) {
        // Skip ignored directories early without descending into large trees like node_modules.
        if (
          matchesIgnorePatterns(`${relPath}/`, ignorePatterns) ||
          matchesIgnorePatterns(`${relPath}/__probe__`, ignorePatterns)
        ) {
          continue;
        }
        await walk(fullPath);
      } else if (entry.isFile()) {
        discovered.push(relPath);
      }
    }
  }

  await walk(rootDir);
  return discovered.sort();
}

function isBinaryBuffer(buf: Buffer): boolean {
  const sampleLength = Math.min(buf.length, 4096);
  for (let i = 0; i < sampleLength; i++) {
    if (buf[i] === 0) {
      return true;
    }
  }
  return false;
}

export async function runAction(options: RunActionOptions): Promise<RunActionResult> {
  const primaryConfigPath = path.join(
    options.workspaceDir,
    options.configPath ?? '.github/yearguard.yml',
  );
  const fallbackConfigPath = path.join(options.workspaceDir, '.yearguard.yml');
  const rawYaml =
    (await readOptionalFile(primaryConfigPath)) ??
    (options.configPath ? null : await readOptionalFile(fallbackConfigPath));

  const fileConfig: PartialYearGuardConfig | undefined = rawYaml
    ? parseConfigYaml(rawYaml)
    : undefined;

  const overrides: PartialYearGuardConfig = {
    ...(options.mode ? { mode: options.mode } : {}),
    ...(options.targetYear ? { targetYear: options.targetYear } : {}),
    ...(options.yearFormat ? { yearFormat: options.yearFormat } : {}),
    ...(options.files && options.files.length > 0 ? { files: options.files } : {}),
    ...(options.prTitle || options.prLabels || options.commitMessage
      ? {
          pr: {
            ...(options.prTitle ? { title: options.prTitle } : {}),
            ...(options.prLabels ? { labels: options.prLabels } : {}),
            ...(options.commitMessage ? { commitMessage: options.commitMessage } : {}),
          },
        }
      : {}),
  };

  const config = resolveConfig(undefined, fileConfig, overrides);
  const targetYear = resolveTargetYear(config);
  const dryRun = options.dryRun ?? false;

  if (!config.enabled) {
    const summary = buildStepSummary([], targetYear, config.mode, dryRun);
    return {
      updated: false,
      targetYear,
      filesChecked: 0,
      filesChanged: [],
      summary,
      results: [],
    };
  }

  const allFiles = await walkWorkspaceFiles(options.workspaceDir, config.ignore);
  const candidateFiles = allFiles.filter((relPath) => matchesConfigFiles(relPath, config));

  const results: FileUpdateResult[] = [];
  for (const relPath of candidateFiles) {
    const absPath = path.join(options.workspaceDir, relPath);
    const info = await stat(absPath);
    if (info.size > MAX_FILE_BYTES) {
      continue;
    }

    const buf = await readFile(absPath);
    if (isBinaryBuffer(buf)) {
      continue;
    }

    const updated = updateCopyrightText(buf.toString('utf8'), {
      filePath: relPath,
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
  const summary = buildStepSummary(results, targetYear, config.mode, dryRun);

  if (changedResults.length === 0 || dryRun) {
    return {
      updated: changedResults.length > 0 && !dryRun,
      targetYear,
      filesChecked: results.length,
      filesChanged: changedResults.map((r) => r.filePath),
      summary,
      results,
    };
  }

  if (options.writeLocalFiles) {
    for (const file of changedResults) {
      await writeFile(path.join(options.workspaceDir, file.filePath), file.updatedContent, 'utf8');
    }
  }

  if (!options.publisher) {
    return {
      updated: true,
      targetYear,
      filesChecked: results.length,
      filesChanged: changedResults.map((r) => r.filePath),
      summary,
      results,
    };
  }

  const repoFullName = `${options.owner}/${options.repo}`;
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
  const branchName = `${config.pr.branchPrefix}${targetYear}`;

  const published = await options.publisher.publish({
    owner: options.owner,
    repo: options.repo,
    mode: config.mode,
    targetYear,
    branchName,
    commitMessage,
    prTitle,
    prBody,
    labels: config.pr.labels,
    draft: config.pr.draft,
    files: changedResults.map((r) => ({ path: r.filePath, content: r.updatedContent })),
  });

  return {
    updated: published.action !== 'pr_unchanged',
    targetYear,
    filesChecked: results.length,
    filesChanged: changedResults.map((r) => r.filePath),
    prNumber: published.prNumber,
    prUrl: published.prUrl,
    commitSha: published.commitSha,
    summary,
    results,
  };
}
