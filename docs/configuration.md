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

## History sections

The default file patterns skip `CHANGELOG.md`. If you add it to `files` (for example via `**/*.md`), it follows the same rules as other Markdown files. Add it to `ignore` to exclude the entire file.

In READMEs and scanned Markdown files, a heading starting with one to six `#` characters and titled `Changelog`, `Change Log`, `Release Notes` or `Version History` starts a protected section. Matching is case-insensitive. Nested headings stay inside the section. Only a heading of the same or higher level outside a code fence ends it.

For example, with a target year of 2027, only the final line changes here.

```markdown
## Changelog
### v1.0
- Fixed Copyright 2021-2025 in the sample license.

## License
© 2023-2026 Acme
```

The final notice becomes `© 2023-2027 Acme`. If your footer follows the changelog, give it a heading like `## License` at the appropriate level. For other section names or underlined headings, use the [inline ignore directives](#inline-ignore-directives) to protect individual notices.

## Safety Protections

- Lines inside Markdown fenced code blocks (`` ``` `` or `~~~`) are never altered.
- Existing ranges retain their start year. The default separator setting preserves hyphens, en dashes, em dashes and surrounding spaces.
- ISO dates (`2026-01-01`) and open-ended ranges (`2020-present`) are preserved.
- FSF canonical license preambles (`Copyright (C) 2007 Free Software Foundation, Inc.`) and placeholders (`[yyyy]`, `<year>`, `YYYY`) are skipped when `protectLicensePreambles: true`.
