import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { applyPlanBatch, createPlan, updatePlan, deletePlan, listPlans, listTrashedPlans, restorePlan, stopHabit } from './service';

const db = vi.hoisted(() => ({
  query: vi.fn(), beginTransaction: vi.fn(), commit: vi.fn(), rollback: vi.fn(), release: vi.fn(),
}));
const range = vi.hoisted(() => vi.fn());
const invalidate = vi.hoisted(() => vi.fn());
vi.mock('../../db/pool', () => ({ pool: { query: db.query, getConnection: async () => db } }));
vi.mock('../../config/env', () => ({ env: { APP_TIME_ZONE: 'Asia/Shanghai' } }));
vi.mock('../reviews/invalidateReviewDates', () => ({ invalidateReviewDates: invalidate, invalidateReviewRange: range }));

const user = { id: 2, username: 'demo', isAdmin: false };
const row = { id: 3, type: 'habit', name: '散步', time: '13:00', checked_days: 2, visible_from: '2026-08-23', stopped_from: '2026-08-25' };
const sql = () => db.query.mock.calls.map(([query]) => query).join('\n');
beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-08-25T00:00:00Z'));
  db.query.mockImplementation(async (query: string) => {
    if (query.includes('FROM plan_operations')) return [[]];
    if (query.includes('FROM users')) return [[{id:user.id}]];
    if (query.includes('INSERT INTO plans')) return [{ insertId: row.id }];
    if (query.includes('UPDATE plans')) return [{ affectedRows: 1 }];
    if (query.includes('FROM checks')) return [[{check_date: '2026-08-23'}, {check_date: '2026-08-24'}]];
    return [[row]];
  });
});
afterEach(() => vi.useRealTimers());

it('lists archived habits for history but filters trash and includes the count for confirmation', async () => {
  expect(await listPlans(user)).toMatchObject([{ stoppedFrom: '2026-08-25', checkedDays: 2 }]);
  expect(sql()).toMatch(/deleted_at IS NULL/);
});
it('stops a habit from the business day forward without deleting a check', async () => {
  const result = await stopHabit(user, {id: row.id}, {day: '2026-08-25'});
  expect(result.stoppedFrom).toBe('2026-08-25');
  expect(sql()).toMatch(/SET stopped_from = \?.*type = 'habit'/s);
  expect(sql()).not.toMatch(/DELETE FROM/);
  expect(db.commit).toHaveBeenCalledOnce();
});
it('refuses stale day confirmation', async () => {
  await expect(stopHabit(user, {id: row.id}, {day: '2026-08-24'})).rejects.toMatchObject({ status: 409 });
  expect(sql()).not.toMatch(/UPDATE plans/);
});
it('moves an owned plan into trash and invalidates its past days in the same transaction', async () => {
  await deletePlan(user, {id: row.id}, {checkedDays:'2'});
  expect(sql()).toMatch(/SET deleted_at = UTC_TIMESTAMP\(\).*user_id = \?/s);
  expect(sql()).not.toMatch(/DELETE FROM/);
  expect(range).toHaveBeenCalledWith(db, user.id, '2026-08-23', '2026-08-24');
  expect(db.commit).toHaveBeenCalledOnce();
});
it('does not hide new check-ins that appeared after confirmation', async () => {
  await expect(deletePlan(user, {id: row.id}, {checkedDays: '1'})).rejects.toMatchObject({ status: 409 });
  expect(db.rollback).toHaveBeenCalledOnce();
  expect(sql()).not.toMatch(/UPDATE plans/);
});
it('reads only recoverable plans and enforces the same deadline on restore', async () => {
  db.query.mockResolvedValueOnce([[{ ...row, restore_until: '2026-09-01T00:00:00Z' }]]);
  expect(await listTrashedPlans(user)).toMatchObject([{ id: 3, restoreUntil: '2026-09-01T00:00:00Z' }]);
  await restorePlan(user, {id: row.id}, {source: 'trash'});
  expect(sql().match(/deleted_at > UTC_TIMESTAMP\(\) - INTERVAL 30 DAY/g)?.length).toBeGreaterThanOrEqual(2);
  expect(sql()).toMatch(/SET deleted_at = NULL/);
});
it('rolls back a change when invalidation cannot be persisted', async () => {
  range.mockRejectedValueOnce(new Error('database'));
  await expect(deletePlan(user, {id: row.id})).rejects.toThrow('database');
  expect(db.rollback).toHaveBeenCalledOnce();
  expect(db.commit).not.toHaveBeenCalled();
});

it('rejects a late append preview before any writes, even without a delete directive', async () => {
  await expect(applyPlanBatch(user, {
    userId: user.id, day: '2026-08-24', mode: 'append', expected: [],
    operationId: 'late-append-number-1', items: [{ type: 'todo', name: '读书', time: '08:00' }],
  })).rejects.toMatchObject({ status: 409 });
  expect(sql()).not.toMatch(/INSERT INTO plans/);
});

it('invalidates the original day on a historical task backfill, even before checking it', async () => {
  await createPlan(user, { type: 'todo', name: '散步', time: '08:00', scheduledDate: '2026-08-24' });
  expect(invalidate).toHaveBeenCalledWith(db, user.id, ['2026-08-24']);
  expect(db.commit).toHaveBeenCalledOnce();
});

it('invalidates an edited habit’s history atomically', async () => {
  db.query.mockImplementation(async (query: string) => {
    if (query.includes('UPDATE plans')) return [{ affectedRows: 1 }];
    return [[{ ...row, stopped_from: null }]];
  });
  await updatePlan(user, { id: row.id }, { name: '早起散步' });
  expect(range).toHaveBeenCalledWith(db, user.id, '2026-08-23', '2026-08-25');
  expect(db.commit).toHaveBeenCalledOnce();
});

it.each(['habit', 'todo'])('rejects changing a %s with recorded history under the check-in lock', async type => {
  db.query.mockResolvedValueOnce([[{ id: row.id }]])
    .mockResolvedValueOnce([[{ ...row, type, checked_days: 3, stopped_from: null }]]);
  await expect(updatePlan(user, { id: row.id }, { type: type === 'habit' ? 'todo' : 'habit' }))
    .rejects.toMatchObject({ status: 409, message: expect.stringContaining('历史统计') });
  expect(sql()).toMatch(/FOR UPDATE[\s\S]*c\.done = 1 OR c\.actual_minutes IS NOT NULL/);
  expect(sql()).not.toMatch(/UPDATE plans|DELETE FROM/);
  expect(db.rollback).toHaveBeenCalledOnce();
});

it('keeps type-preserving edits available and allows conversion without recorded history', async () => {
  const clean = { ...row, checked_days: 0, stopped_from: null };
  db.query.mockResolvedValueOnce([[{ id: row.id }]]).mockResolvedValueOnce([[clean]])
    .mockResolvedValueOnce([{ affectedRows: 1 }])
    .mockResolvedValueOnce([[{ ...clean, type: 'todo', scheduled_date: '2026-08-25' }]]);
  expect(await updatePlan(user, { id: row.id }, { type: 'todo' })).toMatchObject({ type: 'todo' });
  expect(await updatePlan(user, { id: row.id }, { type: 'habit', name: '散步' })).toMatchObject({ type: 'habit' });
  expect(db.commit).toHaveBeenCalledTimes(2);
});
