import { beforeEach, expect, it, vi } from 'vitest';
const query = vi.fn();
const tx = { query, beginTransaction: vi.fn(), commit: vi.fn(), rollback: vi.fn(), release: vi.fn() };
vi.mock('../../db/pool', () => ({ pool: { query: (...args: unknown[]) => query(...args), getConnection: async () => tx } }));
import { excludeSourceDay, listSourceDays } from './sources';

const user = { id: 5, username: 'test', isAdmin: false };
beforeEach(() => { vi.clearAllMocks(); query.mockReset(); });

it('returns only the requested day’s compact evidence and no raw payload', async () => {
  query.mockResolvedValueOnce([[{ id: 8, compact_payload: { token: 'private', dailySemanticFacts: [
    { dateKey: '2026-09-04', summary: '完成了测试工具开发。' }, { dateKey: '2026-09-03', summary: 'excluded' },
  ] } }]]);
  expect(await listSourceDays(user, '2026-09-04')).toEqual([{ id: 8, date: '2026-09-04', summaries: ['完成了测试工具开发。'] }]);
  expect(query.mock.calls[0][1]).toEqual([5, '2026-09-04']);
});

it('vetoes this day only and leaves a permanent exclusion on the source', async () => {
  query.mockResolvedValueOnce([[{ id: 8 }]]).mockResolvedValue([{ affectedRows: 1 }]);
  await excludeSourceDay(user, { id: 8, date: '2026-09-04' });
  expect(query.mock.calls.some(([sql]) => sql.includes('excluded_dates'))).toBe(true);
  expect(query.mock.calls.find(([sql]) => sql.includes('DELETE FROM activity_facts'))?.[1]).toEqual([5, 8, '2026-09-04']);
  expect(query.mock.calls.some(([sql]) => sql.includes('weekly_review_snapshots'))).toBe(true);
  expect(tx.commit).toHaveBeenCalledOnce();
});

it('cannot exclude dates owned by another user', async () => {
  query.mockResolvedValueOnce([[]]);
  await expect(excludeSourceDay(user, { id: 8, date: '2026-09-04' })).rejects.toMatchObject({ status: 404 });
  expect(query).toHaveBeenCalledOnce();
  expect(tx.rollback).toHaveBeenCalledOnce();
});
