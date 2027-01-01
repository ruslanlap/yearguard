import type { Pool } from 'pg';

export interface InstallationRecordInput {
  id: number;
  accountId: number;
  accountLogin: string;
  accountType: string;
  targetSelection: string;
}

export interface RepositoryRecordInput {
  id: number;
  installationId: number;
  owner: string;
  name: string;
  fullName: string;
  defaultBranch?: string;
  isPrivate: boolean;
  isFork?: boolean;
  isArchived?: boolean;
}

export interface SweepCandidateRepo {
  id: number;
  installationId: number;
  owner: string;
  name: string;
  fullName: string;
  defaultBranch: string;
  isFork: boolean;
  isArchived: boolean;
}

export interface RepoScanResultUpdate {
  repoId: number;
  targetYear: number;
  status: string;
  updatedYear?: number;
  prNumber?: number;
  prUrl?: string;
  error?: string;
}

export interface PublicStats {
  activeInstallations: number;
  activeRepositories: number;
  updatedThisYear: number;
}

export interface DbRepository {
  ping(): Promise<boolean>;
  upsertInstallation(input: InstallationRecordInput): Promise<void>;
  markInstallationSuspended(installationId: number, suspended: boolean): Promise<void>;
  markInstallationDeleted(installationId: number): Promise<void>;
  updateInstallationPlan(accountId: number, planTier: string): Promise<void>;
  upsertRepositories(repos: readonly RepositoryRecordInput[]): Promise<void>;
  deactivateRepositories(installationId: number, repoIds: readonly number[]): Promise<void>;
  deactivateMissingRepositories(installationId: number, activeRepoIds: readonly number[]): Promise<void>;
  updateRepositoryMetadata(input: {
    id: number;
    owner?: string;
    name?: string;
    fullName?: string;
    defaultBranch?: string;
    isArchived?: boolean;
    active?: boolean;
  }): Promise<void>;
  getRepositoryById(repoId: number): Promise<SweepCandidateRepo | null>;
  recordRepoScanResult(update: RepoScanResultUpdate): Promise<void>;
  fetchSweepBatch(
    targetYear: number,
    afterRepoId: number,
    limit: number,
    installationId?: number,
  ): Promise<SweepCandidateRepo[]>;
  createSweepRun(targetYear: number, triggeredBy: string): Promise<number>;
  finishSweepRun(
    sweepRunId: number,
    status: string,
    totalRepos: number,
  ): Promise<void>;
  recordWebhookDelivery(deliveryId: string, event: string): Promise<boolean>;
  pruneOldDeliveries(days: number): Promise<number>;
  getPublicStats(targetYear: number): Promise<PublicStats>;
}

export function createDbRepository(pool: Pool): DbRepository {
  return {
    async ping(): Promise<boolean> {
      await pool.query('SELECT 1');
      return true;
    },

    async upsertInstallation(input): Promise<void> {
      await pool.query(
        `
        INSERT INTO installations (
          id, account_id, account_login, account_type, target_selection, uninstalled_at, updated_at
        )
        VALUES ($1, $2, $3, $4, $5, NULL, NOW())
        ON CONFLICT (id) DO UPDATE SET
          account_id = EXCLUDED.account_id,
          account_login = EXCLUDED.account_login,
          account_type = EXCLUDED.account_type,
          target_selection = EXCLUDED.target_selection,
          uninstalled_at = NULL,
          updated_at = NOW();
        `,
        [input.id, input.accountId, input.accountLogin, input.accountType, input.targetSelection],
      );
    },

    async markInstallationSuspended(installationId, suspended): Promise<void> {
      await pool.query(
        `
        UPDATE installations
        SET suspended_at = CASE WHEN $2 THEN NOW() ELSE NULL END,
            updated_at = NOW()
        WHERE id = $1;
        `,
        [installationId, suspended],
      );
    },

    async markInstallationDeleted(installationId): Promise<void> {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(
          `
          UPDATE installations
          SET uninstalled_at = NOW(), updated_at = NOW()
          WHERE id = $1;
          `,
          [installationId],
        );
        await client.query(
          `
          UPDATE repositories
          SET active = FALSE, updated_at = NOW()
          WHERE installation_id = $1;
          `,
          [installationId],
        );
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    },

    async updateInstallationPlan(accountId, planTier): Promise<void> {
      await pool.query(
        `
        UPDATE installations
        SET plan_tier = $2, updated_at = NOW()
        WHERE account_id = $1;
        `,
        [accountId, planTier],
      );
    },

    async upsertRepositories(repos): Promise<void> {
      if (repos.length === 0) {
        return;
      }

      const values: unknown[] = [];
      const placeholders = repos.map((repo, idx) => {
        const offset = idx * 9;
        values.push(
          repo.id,
          repo.installationId,
          repo.owner,
          repo.name,
          repo.fullName,
          repo.defaultBranch ?? 'main',
          repo.isPrivate,
          repo.isFork ?? false,
          repo.isArchived ?? false,
        );
        return `($${offset + 1}, $${offset + 2}, $${offset + 3}, $${offset + 4}, $${offset + 5}, $${offset + 6}, $${offset + 7}, $${offset + 8}, $${offset + 9}, TRUE, NOW())`;
      });

      await pool.query(
        `
        INSERT INTO repositories (
          id, installation_id, owner, name, full_name, default_branch,
          is_private, is_fork, is_archived, active, updated_at
        )
        VALUES ${placeholders.join(', ')}
        ON CONFLICT (id) DO UPDATE SET
          installation_id = EXCLUDED.installation_id,
          owner = EXCLUDED.owner,
          name = EXCLUDED.name,
          full_name = EXCLUDED.full_name,
          default_branch = EXCLUDED.default_branch,
          is_private = EXCLUDED.is_private,
          is_fork = EXCLUDED.is_fork,
          is_archived = EXCLUDED.is_archived,
          active = TRUE,
          updated_at = NOW();
        `,
        values,
      );
    },

    async deactivateRepositories(installationId, repoIds): Promise<void> {
      if (repoIds.length === 0) {
        return;
      }

      await pool.query(
        `
        UPDATE repositories
        SET active = FALSE, updated_at = NOW()
        WHERE installation_id = $1 AND id = ANY($2::bigint[]);
        `,
        [installationId, repoIds],
      );
    },

    async deactivateMissingRepositories(installationId, activeRepoIds): Promise<void> {
      if (activeRepoIds.length === 0) {
        await pool.query(
          `
          UPDATE repositories
          SET active = FALSE, updated_at = NOW()
          WHERE installation_id = $1;
          `,
          [installationId],
        );
        return;
      }

      await pool.query(
        `
        UPDATE repositories
        SET active = FALSE, updated_at = NOW()
        WHERE installation_id = $1 AND NOT (id = ANY($2::bigint[]));
        `,
        [installationId, activeRepoIds],
      );
    },

    async updateRepositoryMetadata(input): Promise<void> {
      await pool.query(
        `
        UPDATE repositories
        SET owner = COALESCE($2, owner),
            name = COALESCE($3, name),
            full_name = COALESCE($4, full_name),
            default_branch = COALESCE($5, default_branch),
            is_archived = COALESCE($6, is_archived),
            active = COALESCE($7, active),
            updated_at = NOW()
        WHERE id = $1;
        `,
        [
          input.id,
          input.owner ?? null,
          input.name ?? null,
          input.fullName ?? null,
          input.defaultBranch ?? null,
          input.isArchived ?? null,
          input.active ?? null,
        ],
      );
    },

    async getRepositoryById(repoId): Promise<SweepCandidateRepo | null> {
      const result = await pool.query<{
        id: string;
        installation_id: string;
        owner: string;
        name: string;
        full_name: string;
        default_branch: string;
        is_fork: boolean;
        is_archived: boolean;
      }>(
        `
        SELECT id, installation_id, owner, name, full_name, default_branch, is_fork, is_archived
        FROM repositories
        WHERE id = $1 AND active = TRUE;
        `,
        [repoId],
      );

      const row = result.rows[0];
      if (!row) {
        return null;
      }

      return {
        id: Number(row.id),
        installationId: Number(row.installation_id),
        owner: row.owner,
        name: row.name,
        fullName: row.full_name,
        defaultBranch: row.default_branch,
        isFork: row.is_fork,
        isArchived: row.is_archived,
      };
    },

    async recordRepoScanResult(update): Promise<void> {
      await pool.query(
        `
        UPDATE repositories
        SET last_checked_year = $2,
            last_checked_at = NOW(),
            last_updated_year = COALESCE($3, last_updated_year),
            last_pr_number = COALESCE($4, last_pr_number),
            last_pr_url = COALESCE($5, last_pr_url),
            last_status = $6,
            last_error = $7,
            updated_at = NOW()
        WHERE id = $1;
        `,
        [
          update.repoId,
          update.targetYear,
          update.updatedYear ?? null,
          update.prNumber ?? null,
          update.prUrl ?? null,
          update.status,
          update.error ?? null,
        ],
      );
    },

    async fetchSweepBatch(targetYear, afterRepoId, limit, installationId): Promise<SweepCandidateRepo[]> {
      const params: unknown[] = [targetYear, afterRepoId, limit];
      let installFilter = '';
      if (installationId !== undefined) {
        params.push(installationId);
        installFilter = `AND r.installation_id = $${params.length}`;
      }

      const result = await pool.query<{
        id: string;
        installation_id: string;
        owner: string;
        name: string;
        full_name: string;
        default_branch: string;
        is_fork: boolean;
        is_archived: boolean;
      }>(
        `
        SELECT r.id, r.installation_id, r.owner, r.name, r.full_name,
               r.default_branch, r.is_fork, r.is_archived
        FROM repositories r
        INNER JOIN installations i ON i.id = r.installation_id
        WHERE r.active = TRUE
          AND r.is_archived = FALSE
          AND i.uninstalled_at IS NULL
          AND i.suspended_at IS NULL
          AND (r.last_checked_year IS NULL OR r.last_checked_year < $1)
          AND r.id > $2
          ${installFilter}
        ORDER BY r.id ASC
        LIMIT $3;
        `,
        params,
      );

      return result.rows.map((row) => ({
        id: Number(row.id),
        installationId: Number(row.installation_id),
        owner: row.owner,
        name: row.name,
        fullName: row.full_name,
        defaultBranch: row.default_branch,
        isFork: row.is_fork,
        isArchived: row.is_archived,
      }));
    },

    async createSweepRun(targetYear, triggeredBy): Promise<number> {
      const result = await pool.query<{ id: string }>(
        `
        INSERT INTO sweep_runs (target_year, triggered_by, status)
        VALUES ($1, $2, 'running')
        RETURNING id;
        `,
        [targetYear, triggeredBy],
      );
      return Number(result.rows[0]?.id ?? 0);
    },

    async finishSweepRun(sweepRunId, status, totalRepos): Promise<void> {
      await pool.query(
        `
        UPDATE sweep_runs
        SET status = $2,
            total_repos = $3,
            finished_at = NOW()
        WHERE id = $1;
        `,
        [sweepRunId, status, totalRepos],
      );
    },

    async recordWebhookDelivery(deliveryId, event): Promise<boolean> {
      const result = await pool.query(
        `
        INSERT INTO webhook_deliveries (delivery_id, event)
        VALUES ($1, $2)
        ON CONFLICT (delivery_id) DO NOTHING;
        `,
        [deliveryId, event],
      );
      return (result.rowCount ?? 0) > 0;
    },

    async pruneOldDeliveries(days): Promise<number> {
      const result = await pool.query(
        `
        DELETE FROM webhook_deliveries
        WHERE received_at < NOW() - ($1::int * INTERVAL '1 day');
        `,
        [days],
      );
      return result.rowCount ?? 0;
    },

    async getPublicStats(targetYear): Promise<PublicStats> {
      const result = await pool.query<{
        active_installations: string;
        active_repositories: string;
        updated_this_year: string;
      }>(
        `
        SELECT
          (SELECT COUNT(*) FROM installations WHERE uninstalled_at IS NULL AND suspended_at IS NULL) AS active_installations,
          (SELECT COUNT(*) FROM repositories r JOIN installations i ON i.id = r.installation_id WHERE r.active = TRUE AND i.uninstalled_at IS NULL) AS active_repositories,
          (SELECT COUNT(*) FROM repositories WHERE active = TRUE AND last_updated_year = $1) AS updated_this_year;
        `,
        [targetYear],
      );

      const row = result.rows[0];
      return {
        activeInstallations: Number(row?.active_installations ?? 0),
        activeRepositories: Number(row?.active_repositories ?? 0),
        updatedThisYear: Number(row?.updated_this_year ?? 0),
      };
    },
  };
}
