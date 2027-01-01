import { describe, expect, it } from 'vitest';
import { buildAppManifest } from '../cli/setup-app.js';

describe('setup-app buildAppManifest', () => {
  it('builds a valid public GitHub App manifest with minimal permissions', () => {
    const manifest = buildAppManifest({
      name: 'YearGuard',
      url: 'https://github.com/ruslanlap/yearguard',
      webhookUrl: 'https://yearguard.example.com/webhooks/github',
      callbackUrl: 'http://127.0.0.1:3456/callback',
      isPublic: true,
    });

    expect(manifest.name).toBe('YearGuard');
    expect(manifest.public).toBe(true);
    expect(manifest.hook_attributes).toEqual({
      url: 'https://yearguard.example.com/webhooks/github',
      active: true,
    });
    expect(manifest.redirect_url).toBe('http://127.0.0.1:3456/callback');
    expect(manifest.default_permissions).toEqual({
      contents: 'write',
      pull_requests: 'write',
      metadata: 'read',
    });
    expect(manifest.default_events).toEqual([
      'installation',
      'installation_repositories',
      'repository',
      'push',
      'marketplace_purchase',
    ]);
    expect(manifest.request_oauth_on_install).toBe(false);
  });

  it('supports private app creation flag', () => {
    const manifest = buildAppManifest({
      webhookUrl: 'https://example.com/webhooks/github',
      callbackUrl: 'http://127.0.0.1:4000/callback',
      isPublic: false,
    });

    expect(manifest.public).toBe(false);
  });
});
