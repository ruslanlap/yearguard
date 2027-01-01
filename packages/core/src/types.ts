export type YearFormat = 'range' | 'replace';

export type RangeSeparator = '-' | '–' | ' - ' | 'preserve';

export type UpdateMode = 'pr' | 'commit' | 'auto';

export type FileKind = 'license' | 'readme' | 'custom';

export interface YearGuardPrConfig {
  branchPrefix: string;
  title: string;
  commitMessage: string;
  labels: string[];
  draft: boolean;
  autoMerge: boolean;
}

export interface YearGuardScheduleConfig {
  skipForks: boolean;
  skipArchived: boolean;
}

export interface YearGuardConfig {
  enabled: boolean;
  mode: UpdateMode;
  yearFormat: YearFormat;
  rangeSeparator: RangeSeparator;
  targetYear: 'auto' | number;
  timezone: string;
  files: string[];
  ignore: string[];
  holders: string[];
  excludeHolders: string[];
  protectLicensePreambles: boolean;
  pr: YearGuardPrConfig;
  schedule: YearGuardScheduleConfig;
}

export interface PartialYearGuardConfig {
  enabled?: boolean;
  mode?: UpdateMode;
  yearFormat?: YearFormat;
  rangeSeparator?: RangeSeparator;
  targetYear?: 'auto' | number;
  timezone?: string;
  files?: string[];
  ignore?: string[];
  holders?: string[];
  excludeHolders?: string[];
  protectLicensePreambles?: boolean;
  pr?: Partial<YearGuardPrConfig>;
  schedule?: Partial<YearGuardScheduleConfig>;
}

export interface LineChange {
  lineNumber: number;
  before: string;
  after: string;
}

export interface FileUpdateResult {
  filePath: string;
  fileKind: FileKind;
  changed: boolean;
  originalContent: string;
  updatedContent: string;
  changes: LineChange[];
  skippedReasons: string[];
}

export interface RepoUpdateSummary {
  targetYear: number;
  filesChecked: number;
  filesChanged: number;
  results: FileUpdateResult[];
}

export interface UpdateTextOptions {
  filePath: string;
  targetYear: number;
  yearFormat?: YearFormat;
  rangeSeparator?: RangeSeparator;
  holders?: string[];
  excludeHolders?: string[];
  protectLicensePreambles?: boolean;
  fileKind?: FileKind;
}
