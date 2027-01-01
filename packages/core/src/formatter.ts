import type { FileUpdateResult } from './types.js';

export interface TemplateVars {
  year: number;
  repo?: string;
  count?: number;
}

export function renderTemplate(template: string, vars: TemplateVars): string {
  return template
    .replaceAll('{{year}}', String(vars.year))
    .replaceAll('{{repo}}', vars.repo ?? '')
    .replaceAll('{{count}}', String(vars.count ?? 0));
}

export function buildPrBody(
  results: readonly FileUpdateResult[],
  targetYear: number,
): string {
  const changed = results.filter((r) => r.changed);
  const totalLines = changed.reduce((sum, r) => sum + r.changes.length, 0);

  const lines: string[] = [
    `## Copyright year update to \`${targetYear}\``,
    '',
    `YearGuard detected outdated copyright notices and updated **${totalLines}** line${totalLines === 1 ? '' : 's'} across **${changed.length}** file${changed.length === 1 ? '' : 's'}.`,
    '',
    '| File | Lines updated |',
    '| :--- | ---: |',
  ];

  for (const file of changed) {
    lines.push(`| \`${file.filePath}\` | ${file.changes.length} |`);
  }

  lines.push('', '### Changes', '');

  for (const file of changed) {
    lines.push(`#### \`${file.filePath}\``, '```diff');
    for (const change of file.changes) {
      lines.push(`@@ line ${change.lineNumber} @@`);
      lines.push(`-${change.before}`);
      lines.push(`+${change.after}`);
    }
    lines.push('```', '');
  }

  lines.push(
    '---',
    '',
    'Customize this behavior via `.github/yearguard.yml` (or org-wide in your `.github` repository).',
    'To keep a specific line unchanged, add `yearguard-ignore-line` or `yearguard-ignore-next-line` in a comment.',
  );

  return lines.join('\n');
}

export function buildStepSummary(
  results: readonly FileUpdateResult[],
  targetYear: number,
  mode: string,
  dryRun: boolean,
): string {
  const changed = results.filter((r) => r.changed);
  const heading = dryRun
    ? `### YearGuard Summary (Dry Run) — Target Year \`${targetYear}\``
    : `### YearGuard Summary — Target Year \`${targetYear}\``;

  if (changed.length === 0) {
    return [
      heading,
      '',
      `Checked **${results.length}** file${results.length === 1 ? '' : 's'}. All copyright notices are already up to date.`,
    ].join('\n');
  }

  const lines: string[] = [
    heading,
    '',
    `Mode: \`${mode}\` | Files checked: **${results.length}** | Files changed: **${changed.length}**`,
    '',
    '| File | Line | Before | After |',
    '| :--- | ---: | :--- | :--- |',
  ];

  for (const file of changed) {
    for (const change of file.changes) {
      const beforeEsc = change.before.trim().replaceAll('|', '\\|');
      const afterEsc = change.after.trim().replaceAll('|', '\\|');
      lines.push(`| \`${file.filePath}\` | ${change.lineNumber} | \`${beforeEsc}\` | \`${afterEsc}\` |`);
    }
  }

  return lines.join('\n');
}
