import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const query = vi.fn();
const db = { query, beginTransaction: vi.fn(), commit: vi.fn(), rollback: vi.fn(), release: vi.fn() };
const invalidate = vi.hoisted(() => vi.fn());
vi.mock('../reviews/invalidateReviewDates', () => ({ invalidateReviewDates: invalidate }));
vi.mock('../../config/env', () => ({ env: { APP_TIME_ZONE: 'Asia/Shanghai' } }));

vi.mock('../../db/pool', () => ({
  pool: { getConnection: async () => db, query: (...args: unknown[]) => query(...args) },
}));

import { resolveActualMinutes, upsertCheck, upsertChecksBatch } from './service';

const user = { id: 1, username: 't', isAdmin: false };

describe('resolveActualMinutes', () => {
  it('undone clears actual', () => {
    expect(resolveActualMinutes(false, 45, 30, 45)).toBeNull();
    expect(resolveActualMinutes(false, undefined, 30, 45)).toBeNull();
    expect(resolveActualMinutes(false, null, 30, 45)).toBeNull();
  });

  it('first complete defaults to plan duration when omitted', () => {
    expect(resolveActualMinutes(true, undefined, 30, null)).toBe(30);
    expect(resolveActualMinutes(true, undefined, 30, undefined)).toBe(30);
  });

  it('omitted re-complete preserves existing custom actual', () => {
    expect(resolveActualMinutes(true, undefined, 30, 45)).toBe(45);
  });

  it('explicit null resets to plan default', () => {
    expect(resolveActualMinutes(true, null, 30, 45)).toBe(30);
    expect(resolveActualMinutes(true, null, null, 45)).toBeNull();
  });

  it('explicit number wins when done', () => {
    expect(resolveActualMinutes(true, 20, 30, 45)).toBe(20);
  });
});

describe('upsertCheck', () => {
  afterEach(() => vi.useRealTimers());
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-08-12T00:00:00Z'));
  });

  it('returns resolved CheckDayState after upsert', async () => {
    query.mockResolvedValueOnce([[{ id: 7, type: 'habit', visible_from: '2026-08-01', duration_minutes: 30 }]]);
    // existing actuals
    query.mockResolvedValueOnce([[]]);
    // insert
    query.mockResolvedValueOnce([{ affectedRows: 1 }]);

    await expect(
      upsertCheck(user, { planId: 7, date: '2026-08-12', done: true }),
    ).resolves.toEqual({ done: true, actualMinutes: 30 });

    expect(query).toHaveBeenLastCalledWith(
      expect.stringMatching(/INSERT INTO checks/i),
      [7, '2026-08-12', 1, 30],
    );
  });

  it('preserves existing custom actual when omitted on re-complete', async () => {
    query.mockResolvedValueOnce([[{ id: 7, type: 'habit', visible_from: '2026-08-01', duration_minutes: 30 }]]);
    query.mockResolvedValueOnce([[{
      plan_id: 7,
      check_date: '2026-08-12',
      actual_minutes: 45,
    }]]);
    query.mockResolvedValueOnce([{ affectedRows: 1 }]);

    await expect(
      upsertCheck(user, { planId: 7, date: '2026-08-12', done: true }),
    ).resolves.toEqual({ done: true, actualMinutes: 45 });
  });

  it('clears actual when undone', async () => {
    query.mockResolvedValueOnce([[{ id: 7, type: 'habit', visible_from: '2026-08-01', duration_minutes: 30 }]]);
    query.mockResolvedValueOnce([[{
      plan_id: 7,
      check_date: '2026-08-12',
      actual_minutes: 45,
    }]]);
    query.mockResolvedValueOnce([{ affectedRows: 1 }]);

    await expect(
      upsertCheck(user, { planId: 7, date: '2026-08-12', done: false }),
    ).resolves.toEqual({ done: false, actualMinutes: null });
  });

  it('explicit null resets to plan default', async () => {
    query.mockResolvedValueOnce([[{ id: 7, type: 'habit', visible_from: '2026-08-01', duration_minutes: 30 }]]);
    query.mockResolvedValueOnce([[{
      plan_id: 7,
      check_date: '2026-08-12',
      actual_minutes: 45,
    }]]);
    query.mockResolvedValueOnce([{ affectedRows: 1 }]);

    await expect(
      upsertCheck(user, { planId: 7, date: '2026-08-12', done: true, actualMinutes: null }),
    ).resolves.toEqual({ done: true, actualMinutes: 30 });
  });

  it.each([
    {type: 'habit', visible_from: '2026-08-13'},
    {type: 'habit', stopped_from: '2026-08-12'},
    {type: 'todo', scheduled_date: '2026-08-10'},
  ])('rejects days outside the plan visibility window for %j', async record => {
    query.mockResolvedValueOnce([[{ id: 7, ...record }]]);
    await expect(upsertCheck(user, { planId: 7, date: '2026-08-12', done: true })).rejects.toMatchObject({ status: 409 });
    expect(db.rollback).toHaveBeenCalledOnce();
    expect(query.mock.calls[0][0]).toMatch(/deleted_at IS NULL.*FOR UPDATE/s);
  });

  it('rejects a future check even in a batch', async () => {
    query.mockResolvedValueOnce([[{id: 7, type: 'habit'}]]);
    await expect(upsertChecksBatch(user, {checks:[{planId: 7,date:'2026-08-13',done:true}]})).rejects.toMatchObject({status:409});
    expect(db.commit).not.toHaveBeenCalled();
  });
  it('invalidates the affected days before commit and rolls back on failure', async () => {
    query.mockResolvedValueOnce([[{id: 7, type: 'habit'}]]).mockResolvedValueOnce([[]]).mockResolvedValueOnce([{affectedRows:1}]);
    invalidate.mockRejectedValueOnce(new Error('write failed'));
    await expect(upsertChecksBatch(user, { checks: [
      {planId: 7,date:'2026-08-11',done:true}, {planId: 7,date:'2026-08-12',done:false},
    ]})).rejects.toThrow('write failed');
    expect(invalidate).toHaveBeenCalledWith(db, user.id, ['2026-08-11','2026-08-12']);
    expect(db.rollback).toHaveBeenCalledOnce();
    expect(db.release).toHaveBeenCalledOnce();
  });
});
