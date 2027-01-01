import { describe, expect, it, vi } from 'vitest';
import type { DbRepository, SweepCandidateRepo } from '../db/repository.js';
import { enqueueAnnualSweep } from '../queue/scheduler.js';

function makeRepo(id: number): SweepCandidateRepo {
  return {
    id,
    installationId: 10 + (id % 3),
    owner: 'acme',
    name: `repo-${id}`,
    fullName: `acme/repo-${id}`,
    defaultBranch: 'main',
    isFork: false,
    isArchived: false,
  };
}

describe('enqueueAnnualSweep', () => {
  it('keyset-paginates across batches and enqueues deterministic staggered jobs', async () => {
    const fetchSweepBatch = vi
      .fn()
      .mockResolvedValueOnce([makeRepo(1), makeRepo(2)])
      .mockResolvedValueOnce([makeRepo(5)]);

    const db = {
      createSweepRun: vi.fn().mockResolvedValue(9),
      finishSweepRun: vi.fn().mockResolvedValue(undefined),
      fetchSweepBatch,
    } as unknown as DbRepository;

    const addBulk = vi.fn().mockResolvedValue([]);

    const result = await enqueueAnnualSweep({
      db,
      queue: { addBulk },
      targetYear: 2027,
      windowSeconds: 3600,
      batchSize: 2,
      triggeredBy: 'test',
    });

    expect(result).toEqual({
      sweepRunId: 9,
      targetYear: 2027,
      enqueuedRepos: 3,
      batches: 2,
    });

    expect(fetchSweepBatch).toHaveBeenNthCalledWith(1, 2027, 0, 2, undefined);
    expect(fetchSweepBatch).toHaveBeenNthCalledWith(2, 2027, 2, 2, undefined);
    expect(addBulk).toHaveBeenCalledTimes(2);
    expect(addBulk.mock.calls[0]?.[0]?.[0]?.opts?.jobId).toBe('scan:1:2027');
    expect(addBulk.mock.calls[1]?.[0]?.[0]?.opts?.jobId).toBe('scan:5:2027');
    expect(db.finishSweepRun).toHaveBeenCalledWith(9, 'completed', 3);
  });
});
