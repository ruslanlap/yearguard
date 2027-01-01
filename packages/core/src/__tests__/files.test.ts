import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG } from '../config.js';
import { classifyFile, matchesConfigFiles, needsRecursiveTree } from '../files.js';

describe('files helpers', () => {
  it('classifies license, readme, and custom files case-insensitively', () => {
    expect(classifyFile('LICENSE')).toBe('license');
    expect(classifyFile('docs/LICENCE.md')).toBe('license');
    expect(classifyFile('COPYING.txt')).toBe('license');
    expect(classifyFile('NOTICE')).toBe('license');
    expect(classifyFile('README.md')).toBe('readme');
    expect(classifyFile('./readme.rst')).toBe('readme');
    expect(classifyFile('src/index.ts')).toBe('custom');
  });

  it('matches default files and rejects ignored directories', () => {
    expect(matchesConfigFiles('LICENSE', DEFAULT_CONFIG)).toBe(true);
    expect(matchesConfigFiles('LICENCE.txt', DEFAULT_CONFIG)).toBe(true);
    expect(matchesConfigFiles('README.md', DEFAULT_CONFIG)).toBe(true);
    expect(matchesConfigFiles('node_modules/pkg/LICENSE', DEFAULT_CONFIG)).toBe(false);
    expect(matchesConfigFiles('vendor/foo/README.md', DEFAULT_CONFIG)).toBe(false);
    expect(matchesConfigFiles('src/app.ts', DEFAULT_CONFIG)).toBe(false);
  });

  it('detects whether recursive git tree fetch is required', () => {
    expect(needsRecursiveTree(DEFAULT_CONFIG)).toBe(false);
    expect(needsRecursiveTree({ files: ['LICENSE', 'packages/*/LICENSE'] })).toBe(true);
    expect(needsRecursiveTree({ files: ['**/LICENSE'] })).toBe(true);
  });
});
