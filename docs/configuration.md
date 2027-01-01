# Configuration Reference

Configure YearGuard per repository at `.github/yearguard.yml` (or `.yearguard.yml`), or organization-wide in `<org>/.github/yearguard.yml`. Repository settings override organization defaults (with deep merging for `pr` and `schedule`).

## Full Example

```yaml
enabled: true
mode: pr                # pr | commit | auto (commit with PR fallback on branch protection)
yearFormat: range       # range (2026 -> 2026-2027) | replace (2026 -> 2027)
rangeSeparator: preserve # preserve | "-" | "–" | " - "
targetYear: auto        # auto | 2027
timezone: UTC           # Any IANA timezone (e.g. Europe/Kyiv)

files:
  - LICENSE
  - LICENSE.*
  - LICENCE
  - LICENCE.*
  - COPYING
  - COPYING.*
  - NOTICE
  - NOTICE.*
  - README
  - README.*

ignore:
  - node_modules/**
  - vendor/**
  - third_party/**
  - dist/**
  - build/**
  - .git/**

# Optional copyright holder filters (case-insensitive substring match)
holders: []
excludeHolders: []

# Protects verbatim FSF GPL/LGPL/AGPL license-steward notices and template placeholders
protectLicensePreambles: true

pr:
  branchPrefix: yearguard/update-year-
  title: 'chore(license): update copyright year to {{year}}'
  commitMessage: 'chore(license): update copyright year to {{year}}'
  labels:
    - maintenance
    - yearguard
  draft: false
  autoMerge: false

schedule:
  skipForks: true
  skipArchived: true
```

## Template Variables

`pr.title` and `pr.commitMessage` support:
- `{{year}}` — resolved target year (e.g. `2027`)
- `{{repo}}` — `owner/name`
- `{{count}}` — number of modified files

## Inline Ignore Directives

- Skip an entire file: `<!-- yearguard-ignore-file -->` or `# yearguard-ignore-file`
- Skip the current line: `Copyright (c) 2025 Legacy Co <!-- yearguard-ignore-line -->`
- Skip the next line:
  ```markdown
  <!-- yearguard-ignore-next-line -->
  Copyright (c) 2025 Frozen Vendor
  ```

## Safety Protections

- Lines inside Markdown fenced code blocks (`` ``` `` or `~~~`) are never altered.
- ISO dates (`2026-01-01`) and open-ended ranges (`2020-present`) are preserved.
- FSF canonical license preambles (`Copyright (C) 2007 Free Software Foundation, Inc.`) and placeholders (`[yyyy]`, `<year>`, `YYYY`) are skipped when `protectLicensePreambles: true`.
