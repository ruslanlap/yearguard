import { classifyFile } from './files.js';
import type {
  FileUpdateResult,
  LineChange,
  RangeSeparator,
  UpdateTextOptions,
  YearFormat,
} from './types.js';

const IGNORE_FILE_RE = /yearguard-ignore-file/i;
const IGNORE_NEXT_LINE_RE = /yearguard-ignore-next-line/i;
const IGNORE_LINE_RE = /yearguard-ignore-line/i;

const FSF_STEWARD_RE = /Free Software Foundation,\s*Inc\./i;
const FSF_CANONICAL_YEARS = new Set([1989, 1991, 1999, 2007]);
const PLACEHOLDER_RE = /\[yyyy\]|<year>|\bYYYY\b|\byyyy\b/;

const MARKDOWN_EXT_RE = /\.(md|mdx|markdown|rst)$/i;
const FENCE_OPEN_RE = /^\s*(`{3,}|~{3,})/;

const QUICK_COPYRIGHT_CUE_RE = /copyright|©|\([cC]\)|&copy;|&#169;|&#[xX][aA]9;/i;

const YEAR_TOKEN = String.raw`(?:19[7-9]\d|20\d{2}|21\d{2})`;
const SEP_TOKEN = String.raw`(?:[ \t]*[-–][ \t]*)`;
const EARLIER_LIST = String.raw`(?:${YEAR_TOKEN}(?:${SEP_TOKEN}${YEAR_TOKEN})?[ \t]*,[ \t]*)*`;
const TRAILING_PART = String.raw`(${YEAR_TOKEN})(?:(${SEP_TOKEN})(${YEAR_TOKEN}|present))?`;

// Guard against ISO dates like 2026-01-01 or 2026-01 immediately following a single year.
const ISO_DATE_GUARD = String.raw`(?![ \t]*[-–][ \t]*\d{2}(?!\d))`;

const COPYRIGHT_WORD_RE = new RegExp(
  String.raw`(\bcopyright\b(?:[ \t]*(?:\([cC]\)|©|&copy;|&#169;|&#[xX][aA]9;|:|\bby\b)){0,3}[ \t]+)(${EARLIER_LIST})(${TRAILING_PART})${ISO_DATE_GUARD}`,
  'i',
);

const STANDALONE_AFTER_PREFIX_RE = new RegExp(
  String.raw`^((?:©|\([cC]\)|&copy;|&#169;|&#[xX][aA]9;)[ \t]*)(${EARLIER_LIST})(${TRAILING_PART})${ISO_DATE_GUARD}`,
  'i',
);

const LEADING_PREFIX_CHARS = new Set([' ', '\t', '-', '*', '>', '#', '_']);

function findStandalonePrefixEnd(line: string): number {
  let pos = 0;
  const len = line.length;

  while (pos < len) {
    const ch = line[pos]!;
    if (LEADING_PREFIX_CHARS.has(ch)) {
      pos += 1;
      continue;
    }

    if (ch === '<' && pos + 2 < len) {
      const next = line[pos + 1]!;
      const isAlpha =
        (next >= 'a' && next <= 'z') || (next >= 'A' && next <= 'Z');
      if (isAlpha) {
        const closeIdx = line.indexOf('>', pos + 2);
        if (closeIdx !== -1 && closeIdx - pos <= 120) {
          pos = closeIdx + 1;
          continue;
        }
      }
    }

    break;
  }

  return pos;
}

function isFenceToggle(line: string, currentFence: { char: string; length: number } | null): {
  isFenceLine: boolean;
  nextFence: { char: string; length: number } | null;
} {
  const match = FENCE_OPEN_RE.exec(line);
  if (!match?.[1]) {
    return { isFenceLine: false, nextFence: currentFence };
  }

  const marker = match[1];
  const char = marker[0]!;
  const length = marker.length;

  if (!currentFence) {
    return { isFenceLine: true, nextFence: { char, length } };
  }

  if (char === currentFence.char && length >= currentFence.length && /^\s*(?:`{3,}|~{3,})\s*$/.test(line)) {
    return { isFenceLine: true, nextFence: null };
  }

  return { isFenceLine: false, nextFence: currentFence };
}

function shouldSkipByHolder(
  line: string,
  holders: readonly string[],
  excludeHolders: readonly string[],
): boolean {
  const lower = line.toLowerCase();

  if (excludeHolders.length > 0 && excludeHolders.some((h) => lower.includes(h.toLowerCase()))) {
    return true;
  }

  if (holders.length > 0 && !holders.some((h) => lower.includes(h.toLowerCase()))) {
    return true;
  }

  return false;
}

function isProtectedPreamble(line: string, startYear: number, endYear: number | null): boolean {
  if (PLACEHOLDER_RE.test(line)) {
    return true;
  }

  if (FSF_STEWARD_RE.test(line)) {
    if (FSF_CANONICAL_YEARS.has(startYear)) {
      return true;
    }
    if (endYear !== null && FSF_CANONICAL_YEARS.has(endYear)) {
      return true;
    }
  }

  return false;
}

function formatTrailingYear(
  startYear: number,
  separator: string | undefined,
  endToken: string | undefined,
  targetYear: number,
  yearFormat: YearFormat,
  rangeSeparator: RangeSeparator,
): string | null {
  if (startYear < 1970 || startYear >= targetYear) {
    return null;
  }

  if (endToken !== undefined) {
    if (endToken.toLowerCase() === 'present') {
      return null;
    }

    const endYear = Number.parseInt(endToken, 10);
    if (!Number.isInteger(endYear) || endYear >= targetYear) {
      return null;
    }

    const resolvedSep = rangeSeparator === 'preserve' ? (separator ?? '-') : rangeSeparator;
    return `${startYear}${resolvedSep}${targetYear}`;
  }

  if (yearFormat === 'replace') {
    return String(targetYear);
  }

  const newSep = rangeSeparator === 'preserve' ? '-' : rangeSeparator;
  return `${startYear}${newSep}${targetYear}`;
}

function tryUpdateLine(
  line: string,
  targetYear: number,
  yearFormat: YearFormat,
  rangeSeparator: RangeSeparator,
  holders: readonly string[],
  excludeHolders: readonly string[],
  protectLicensePreambles: boolean,
): { updated: string; skippedReason?: string } {
  if (!QUICK_COPYRIGHT_CUE_RE.test(line)) {
    return { updated: line };
  }

  let match = COPYRIGHT_WORD_RE.exec(line);
  let startIdx = match ? match.index : 0;

  if (!match) {
    const prefixEnd = findStandalonePrefixEnd(line);
    const standaloneMatch = STANDALONE_AFTER_PREFIX_RE.exec(line.slice(prefixEnd));
    if (standaloneMatch) {
      match = standaloneMatch;
      startIdx = prefixEnd;
    }
  }

  if (!match) {
    return { updated: line };
  }

  const fullMatch = match[0];
  const prefix = match[1] ?? '';
  const earlierList = match[2] ?? '';
  const startYearStr = match[4];
  const separator = match[5];
  const endToken = match[6];

  if (!startYearStr) {
    return { updated: line };
  }

  const startYear = Number.parseInt(startYearStr, 10);
  const endYear =
    endToken && endToken.toLowerCase() !== 'present'
      ? Number.parseInt(endToken, 10)
      : null;

  if (protectLicensePreambles && isProtectedPreamble(line, startYear, endYear)) {
    return { updated: line, skippedReason: 'protected_preamble' };
  }

  if (shouldSkipByHolder(line, holders, excludeHolders)) {
    return { updated: line, skippedReason: 'filtered_holder' };
  }

  const formattedTrailing = formatTrailingYear(
    startYear,
    separator,
    endToken,
    targetYear,
    yearFormat,
    rangeSeparator,
  );

  if (formattedTrailing === null) {
    return { updated: line };
  }

  const replacement = `${prefix}${earlierList}${formattedTrailing}`;
  const updated =
    line.slice(0, startIdx) + replacement + line.slice(startIdx + fullMatch.length);

  return { updated };
}

export function updateCopyrightText(
  content: string,
  options: UpdateTextOptions,
): FileUpdateResult {
  const fileKind = options.fileKind ?? classifyFile(options.filePath);
  const yearFormat = options.yearFormat ?? 'range';
  const rangeSeparator = options.rangeSeparator ?? 'preserve';
  const holders = options.holders ?? [];
  const excludeHolders = options.excludeHolders ?? [];
  const protectLicensePreambles = options.protectLicensePreambles ?? true;

  if (IGNORE_FILE_RE.test(content)) {
    return {
      filePath: options.filePath,
      fileKind,
      changed: false,
      originalContent: content,
      updatedContent: content,
      changes: [],
      skippedReasons: ['ignored_by_directive'],
    };
  }

  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const hasTrailingEol = content.endsWith(eol);
  const rawLines = content.split(/\r\n|\n/);
  const lines = hasTrailingEol ? rawLines.slice(0, -1) : rawLines;

  const trackFences = fileKind === 'readme' || MARKDOWN_EXT_RE.test(options.filePath);
  let activeFence: { char: string; length: number } | null = null;
  let ignoreNextLine = false;

  const updatedLines: string[] = [];
  const changes: LineChange[] = [];
  const skippedReasons = new Set<string>();

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';

    if (trackFences) {
      const fenceResult = isFenceToggle(line, activeFence);
      activeFence = fenceResult.nextFence;
      if (fenceResult.isFenceLine || activeFence !== null) {
        updatedLines.push(line);
        ignoreNextLine = false;
        continue;
      }
    }

    if (IGNORE_NEXT_LINE_RE.test(line)) {
      updatedLines.push(line);
      ignoreNextLine = true;
      continue;
    }

    if (ignoreNextLine) {
      ignoreNextLine = false;
      updatedLines.push(line);
      skippedReasons.add('ignored_by_directive');
      continue;
    }

    if (IGNORE_LINE_RE.test(line)) {
      updatedLines.push(line);
      skippedReasons.add('ignored_by_directive');
      continue;
    }

    const result = tryUpdateLine(
      line,
      options.targetYear,
      yearFormat,
      rangeSeparator,
      holders,
      excludeHolders,
      protectLicensePreambles,
    );

    if (result.skippedReason) {
      skippedReasons.add(result.skippedReason);
    }

    if (result.updated !== line) {
      changes.push({
        lineNumber: i + 1,
        before: line,
        after: result.updated,
      });
    }

    updatedLines.push(result.updated);
  }

  const updatedContent =
    updatedLines.join(eol) + (hasTrailingEol ? eol : '');

  return {
    filePath: options.filePath,
    fileKind,
    changed: changes.length > 0,
    originalContent: content,
    updatedContent,
    changes,
    skippedReasons: [...skippedReasons],
  };
}
