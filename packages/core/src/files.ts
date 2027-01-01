import picomatch from 'picomatch';
import type { FileKind, YearGuardConfig } from './types.js';

const LICENSE_BASENAME_RE = /^(licen[cs]e|copying|unlicense|notice)(\..+)?$/i;
const README_BASENAME_RE = /^readme(\..+)?$/i;

export function normalizeRepoPath(filePath: string): string {
  return filePath
    .replaceAll('\\', '/')
    .replace(/^(?:\.\/)+/, '')
    .replace(/^\/+/, '');
}

function getBasename(normalizedPath: string): string {
  const idx = normalizedPath.lastIndexOf('/');
  return idx === -1 ? normalizedPath : normalizedPath.slice(idx + 1);
}

export function classifyFile(filePath: string): FileKind {
  const normalized = normalizeRepoPath(filePath);
  const base = getBasename(normalized);

  if (LICENSE_BASENAME_RE.test(base)) {
    return 'license';
  }
  if (README_BASENAME_RE.test(base)) {
    return 'readme';
  }
  return 'custom';
}

export function matchesIgnorePatterns(
  filePath: string,
  ignorePatterns: readonly string[],
): boolean {
  const normalized = normalizeRepoPath(filePath);
  if (!normalized || ignorePatterns.length === 0) {
    return false;
  }

  return ignorePatterns.some((pattern) =>
    picomatch(normalizeRepoPath(pattern), { nocase: true, dot: true })(normalized),
  );
}

export function matchesConfigFiles(
  filePath: string,
  config: Pick<YearGuardConfig, 'files' | 'ignore'>,
): boolean {
  const normalized = normalizeRepoPath(filePath);
  if (!normalized) {
    return false;
  }

  if (matchesIgnorePatterns(normalized, config.ignore)) {
    return false;
  }

  return config.files.some((pattern) =>
    picomatch(normalizeRepoPath(pattern), { nocase: true, dot: true })(normalized),
  );
}

export function needsRecursiveTree(config: Pick<YearGuardConfig, 'files'>): boolean {
  return config.files.some((pattern) => {
    const normalized = normalizeRepoPath(pattern);
    return normalized.includes('/') || normalized.includes('**');
  });
}
