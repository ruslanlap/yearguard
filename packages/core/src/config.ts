import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import type { PartialYearGuardConfig, YearGuardConfig } from './types.js';

const YearFormatSchema = z.enum(['range', 'replace']);
const RangeSeparatorSchema = z.enum(['-', '–', ' - ', 'preserve']);
const UpdateModeSchema = z.enum(['pr', 'commit', 'auto']);
const TargetYearSchema = z.union([
  z.literal('auto'),
  z.number().int().min(1970).max(2999),
]);

const PrConfigBaseSchema = z.object({
  branchPrefix: z.string().min(1).max(120),
  title: z.string().min(1).max(256),
  commitMessage: z.string().min(1).max(256),
  labels: z.array(z.string().min(1).max(50)).max(20),
  draft: z.boolean(),
  autoMerge: z.boolean(),
});

const ScheduleConfigBaseSchema = z.object({
  skipForks: z.boolean(),
  skipArchived: z.boolean(),
});

const PrConfigSchema = z.object({
  branchPrefix: z.string().min(1).max(120).default('yearguard/update-year-'),
  title: z
    .string()
    .min(1)
    .max(256)
    .default('chore(license): update copyright year to {{year}}'),
  commitMessage: z
    .string()
    .min(1)
    .max(256)
    .default('chore(license): update copyright year to {{year}}'),
  labels: z.array(z.string().min(1).max(50)).max(20).default(['maintenance', 'yearguard']),
  draft: z.boolean().default(false),
  autoMerge: z.boolean().default(false),
});

const ScheduleConfigSchema = z.object({
  skipForks: z.boolean().default(true),
  skipArchived: z.boolean().default(true),
});

export const DEFAULT_CONFIG: YearGuardConfig = {
  enabled: true,
  mode: 'pr',
  yearFormat: 'range',
  rangeSeparator: 'preserve',
  targetYear: 'auto',
  timezone: 'UTC',
  files: [
    'LICENSE',
    'LICENSE.*',
    'LICENCE',
    'LICENCE.*',
    'COPYING',
    'COPYING.*',
    'NOTICE',
    'NOTICE.*',
    'README',
    'README.*',
  ],
  ignore: [
    'node_modules/**',
    'vendor/**',
    'third_party/**',
    'dist/**',
    'build/**',
    '.git/**',
  ],
  holders: [],
  excludeHolders: [],
  protectLicensePreambles: true,
  pr: {
    branchPrefix: 'yearguard/update-year-',
    title: 'chore(license): update copyright year to {{year}}',
    commitMessage: 'chore(license): update copyright year to {{year}}',
    labels: ['maintenance', 'yearguard'],
    draft: false,
    autoMerge: false,
  },
  schedule: {
    skipForks: true,
    skipArchived: true,
  },
};

export const YearGuardConfigSchema = z.object({
  enabled: z.boolean().default(DEFAULT_CONFIG.enabled),
  mode: UpdateModeSchema.default(DEFAULT_CONFIG.mode),
  yearFormat: YearFormatSchema.default(DEFAULT_CONFIG.yearFormat),
  rangeSeparator: RangeSeparatorSchema.default(DEFAULT_CONFIG.rangeSeparator),
  targetYear: TargetYearSchema.default(DEFAULT_CONFIG.targetYear),
  timezone: z.string().min(1).max(100).default(DEFAULT_CONFIG.timezone),
  files: z.array(z.string().min(1).max(200)).min(1).max(100).default([...DEFAULT_CONFIG.files]),
  ignore: z.array(z.string().min(1).max(200)).max(100).default([...DEFAULT_CONFIG.ignore]),
  holders: z.array(z.string().min(1).max(200)).max(100).default([...DEFAULT_CONFIG.holders]),
  excludeHolders: z
    .array(z.string().min(1).max(200))
    .max(100)
    .default([...DEFAULT_CONFIG.excludeHolders]),
  protectLicensePreambles: z.boolean().default(DEFAULT_CONFIG.protectLicensePreambles),
  pr: PrConfigSchema.default({ ...DEFAULT_CONFIG.pr }),
  schedule: ScheduleConfigSchema.default({ ...DEFAULT_CONFIG.schedule }),
});

const PartialPrConfigSchema = PrConfigBaseSchema.partial().strict();
const PartialScheduleConfigSchema = ScheduleConfigBaseSchema.partial().strict();

const PartialYearGuardConfigSchema = z
  .object({
    enabled: z.boolean().optional(),
    mode: UpdateModeSchema.optional(),
    yearFormat: YearFormatSchema.optional(),
    rangeSeparator: RangeSeparatorSchema.optional(),
    targetYear: TargetYearSchema.optional(),
    timezone: z.string().min(1).max(100).optional(),
    files: z.array(z.string().min(1).max(200)).min(1).max(100).optional(),
    ignore: z.array(z.string().min(1).max(200)).max(100).optional(),
    holders: z.array(z.string().min(1).max(200)).max(100).optional(),
    excludeHolders: z.array(z.string().min(1).max(200)).max(100).optional(),
    protectLicensePreambles: z.boolean().optional(),
    pr: PartialPrConfigSchema.optional(),
    schedule: PartialScheduleConfigSchema.optional(),
  })
  .strict();

export function parseConfigYaml(yamlStr: string): PartialYearGuardConfig {
  if (!yamlStr.trim()) {
    return {};
  }

  const parsed: unknown = parseYaml(yamlStr);
  if (parsed === null || parsed === undefined) {
    return {};
  }
  if (typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('YearGuard configuration must be a YAML mapping object.');
  }

  const result = PartialYearGuardConfigSchema.safeParse(parsed);
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `${issue.path.join('.') || 'root'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid YearGuard configuration: ${details}`);
  }

  return result.data;
}

function mergePartial(
  base: YearGuardConfig,
  patch: PartialYearGuardConfig | undefined,
): YearGuardConfig {
  if (!patch) {
    return base;
  }

  return {
    enabled: patch.enabled ?? base.enabled,
    mode: patch.mode ?? base.mode,
    yearFormat: patch.yearFormat ?? base.yearFormat,
    rangeSeparator: patch.rangeSeparator ?? base.rangeSeparator,
    targetYear: patch.targetYear ?? base.targetYear,
    timezone: patch.timezone ?? base.timezone,
    files: patch.files ? [...patch.files] : [...base.files],
    ignore: patch.ignore ? [...patch.ignore] : [...base.ignore],
    holders: patch.holders ? [...patch.holders] : [...base.holders],
    excludeHolders: patch.excludeHolders ? [...patch.excludeHolders] : [...base.excludeHolders],
    protectLicensePreambles: patch.protectLicensePreambles ?? base.protectLicensePreambles,
    pr: {
      branchPrefix: patch.pr?.branchPrefix ?? base.pr.branchPrefix,
      title: patch.pr?.title ?? base.pr.title,
      commitMessage: patch.pr?.commitMessage ?? base.pr.commitMessage,
      labels: patch.pr?.labels ? [...patch.pr.labels] : [...base.pr.labels],
      draft: patch.pr?.draft ?? base.pr.draft,
      autoMerge: patch.pr?.autoMerge ?? base.pr.autoMerge,
    },
    schedule: {
      skipForks: patch.schedule?.skipForks ?? base.schedule.skipForks,
      skipArchived: patch.schedule?.skipArchived ?? base.schedule.skipArchived,
    },
  };
}

export function resolveConfig(
  orgConfig?: PartialYearGuardConfig,
  repoConfig?: PartialYearGuardConfig,
  overrides?: PartialYearGuardConfig,
): YearGuardConfig {
  const afterOrg = mergePartial(DEFAULT_CONFIG, orgConfig);
  const afterRepo = mergePartial(afterOrg, repoConfig);
  const merged = mergePartial(afterRepo, overrides);
  return YearGuardConfigSchema.parse(merged);
}

export function resolveTargetYear(config: Pick<YearGuardConfig, 'targetYear' | 'timezone'>, now = new Date()): number {
  if (typeof config.targetYear === 'number') {
    return config.targetYear;
  }

  try {
    const formatted = new Intl.DateTimeFormat('en-US', {
      timeZone: config.timezone,
      year: 'numeric',
    }).format(now);
    const parsed = Number.parseInt(formatted, 10);
    if (Number.isInteger(parsed) && parsed >= 1970 && parsed <= 2999) {
      return parsed;
    }
  } catch {
    // Fall back to UTC if an invalid IANA timezone is configured.
  }

  return now.getUTCFullYear();
}
