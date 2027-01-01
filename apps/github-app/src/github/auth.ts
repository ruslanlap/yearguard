import { createAppAuth } from '@octokit/auth-app';
import { graphql as baseGraphql } from '@octokit/graphql';
import { Octokit } from '@octokit/rest';

export interface InstallationClients {
  octokit: Octokit;
  graphql: typeof baseGraphql;
}

export interface GitHubAuthFactory {
  getInstallationClients(installationId: number): Promise<InstallationClients>;
}

const MAX_CACHED_INSTALLATIONS = 5000;
const CLIENT_TTL_MS = 45 * 60 * 1000; // Refresh tokens before GitHub's 1h expiry

export function createGitHubAuthFactory(
  appId: string,
  privateKey: string,
): GitHubAuthFactory {
  const auth = createAppAuth({ appId, privateKey });
  const cache = new Map<number, { clients: InstallationClients; expiresAt: number }>();

  return {
    async getInstallationClients(installationId: number): Promise<InstallationClients> {
      const now = Date.now();
      const cached = cache.get(installationId);
      if (cached && cached.expiresAt > now) {
        // Refresh insertion order for simple LRU eviction.
        cache.delete(installationId);
        cache.set(installationId, cached);
        return cached.clients;
      }

      const installationAuth = await auth({ type: 'installation', installationId });
      const octokit = new Octokit({ auth: installationAuth.token });
      const graphql = baseGraphql.defaults({
        headers: {
          authorization: `token ${installationAuth.token}`,
        },
      });

      const clients: InstallationClients = { octokit, graphql };
      if (cache.size >= MAX_CACHED_INSTALLATIONS) {
        const oldestKey = cache.keys().next().value;
        if (oldestKey !== undefined) {
          cache.delete(oldestKey);
        }
      }
      cache.set(installationId, { clients, expiresAt: now + CLIENT_TTL_MS });
      return clients;
    },
  };
}
