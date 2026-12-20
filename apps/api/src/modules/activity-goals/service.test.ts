import { beforeEach, describe, expect, it, vi } from 'vitest';

const query = vi.fn();
const lock = vi.fn();
const tx = { beginTransaction: vi.fn(), commit: vi.fn(), rollback: vi.fn(), release: vi.fn(),
  query: (sql: string, values: unknown[]) => sql.includes('FROM users') ? lock(sql, values) : query(sql, values),
};
vi.mock('../../db/pool', () => ({ pool: { query: (...args: unknown[]) => query(...args), getConnection: async () => tx } }));

import { archiveActivityGoal, createActivityGoal, updateActivityGoal } from './service';

const owner = { id: 1, username: 'owner', isAdmin: false };
const other = { id: 2, username: 'other', isAdmin: false };
const payload = { title: 'Ship activity intelligence', priorityRank: 1, timeHorizon: 'medium_term', successSignals: ['A real vertical slice'] };

describe('activity goals service', () => {
  beforeEach(() => {
    query.mockReset();
    vi.clearAllMocks();
    lock.mockResolvedValue([[{ id: 1 }]]);
  });

  it('rejects concurrent edits and archives without dirtying history', async () => {
    query.mockImplementation(async sql => /UPDATE activity_goals/.test(sql) ? [{ affectedRows: 0 }] : [[{ id: 12, version: 3 }]]);
    await expect(updateActivityGoal(owner, { id: 12 }, { title: 'new', version: 2 })).rejects.toMatchObject({ status: 409 });
    await expect(archiveActivityGoal(owner, { id: 12 }, { version: 2 })).rejects.toMatchObject({ status: 409 });
    expect(query.mock.calls[0]).toEqual([expect.stringContaining('AND version = ?'), ['new', 12, 1, 2]]);
    expect(query.mock.calls.some(([sql]) => sql.includes('weekly_activity_intelligence'))).toBe(false);
    expect(tx.rollback).toHaveBeenCalledTimes(2);
  });

  it('persists a snapshot in the same transaction and invalidates only the effective week or later', async () => {
    query.mockResolvedValueOnce([{ affectedRows: 1 }]).mockResolvedValueOnce([[{
      id: 12, version: 4, status: 'archived', title: 'prior', success_signals: [], anti_goals: [],
    }]]);
    await expect(archiveActivityGoal(owner, { id: 12 }, { version: 3 })).resolves.toMatchObject({ version: 4 });
    const snapshot = query.mock.calls.find(([sql]) => sql.includes('INSERT INTO activity_goal_snapshots'));
    expect(snapshot).toBeDefined();
    const dirty = query.mock.calls.find(([sql]) => sql.includes('weekly_activity_intelligence'));
    expect(dirty?.[0]).toContain('week_start >= ?');
    expect(dirty?.[1]).toEqual([1, snapshot?.[1][2]]);
    expect(tx.commit).toHaveBeenCalledOnce();
  });

  it('creates a goal scoped to the authenticated user', async () => {
    query.mockResolvedValueOnce([{ insertId: 12 }]).mockResolvedValueOnce([[{
      id: 12, title: payload.title, description: null, priority_rank: 1, time_horizon: 'medium_term', status: 'active', domain: null, success_signals: [], anti_goals: [], version: 1, created_at: '2026-08-30T00:00:00Z', updated_at: '2026-08-30T00:00:00Z',
    }]]);

    await expect(createActivityGoal(owner, payload)).resolves.toMatchObject({ id: 12, title: payload.title, status: 'active' });
    expect(query.mock.calls[0]?.[1]?.[0]).toBe(1);
  });

  it('cannot update or archive another users goal even when its id is known', async () => {
    query.mockResolvedValue([{ affectedRows: 0 }]);

    await expect(updateActivityGoal(other, { id: 12 }, { title: 'steal it', version: 1 })).rejects.toMatchObject({ status: 404 });
    await expect(archiveActivityGoal(other, { id: 12 }, { version: 1 })).rejects.toMatchObject({ status: 404 });

    for (const [sql, values] of query.mock.calls) {
      expect(String(sql)).toMatch(/WHERE id = \? AND user_id = \?/i);
      expect(values).toContain(2);
    }
  });
});
