import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPlan, listPlans, applyPlanBatch, updatePlan } from './service';

const db = vi.hoisted(() => ({
  query: vi.fn(), beginTransaction: vi.fn(), commit: vi.fn(), rollback: vi.fn(), release: vi.fn(),
}));
vi.mock('../reviews/invalidateReviewDates', () => ({
  invalidateReviewDates: vi.fn(), invalidateReviewRange: vi.fn(),
}));
vi.mock('../../db/pool', () => ({ pool: { query: db.query, getConnection: async () => db } }));
vi.mock('../../config/env', () => ({ env: { APP_TIME_ZONE: 'Asia/Shanghai' } }));

const user = { id: 5, username: 'test', isAdmin: false };
const day = '2026-09-01';
const row = { id: 7, type: 'todo', name: '实验', time: '09:00', scheduled_date: day, sort_order: 0 };
const expected = [{ id: 7, name: row.name, time: row.time, description: null, durationMinutes: null }];
const item = { type: 'todo', name: '实验', time: '13:00' };
const operationId = 'test-operation-id';
const batch = { userId: user.id, day, mode: 'replace', expected, items: [item], operationId };
let records: object[];
let receipt: { request_hash: string; plan_ids: number[] } | undefined;
let inserted: number;
const statements = (pattern: RegExp) => db.query.mock.calls.filter(([sql]) => pattern.test(sql));

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-09-01T10:00:00Z'));
  records = [row];
  receipt = undefined;
  inserted = 0;
  db.query.mockImplementation(async (sql: string, args: unknown[]) => {
    if (/FROM users/i.test(sql)) return [[{ id: user.id }]];
    if (/FROM plan_operations/i.test(sql)) return [receipt ? [receipt] : []];
    if (/INSERT INTO plan_operations/i.test(sql)) {
      receipt = { request_hash: args[2] as string, plan_ids: JSON.parse(args[3] as string) };
      return [{ affectedRows: 1 }];
    }
    if (/FROM plans p/i.test(sql)) {
      return [/AND p\.id = \?/i.test(sql) ? records.filter((r: any) => r.id === args[1]) : records];
    }
    if (/INSERT INTO plans /i.test(sql)) {
      inserted++;
      records.push({ ...row, id: 7 + inserted, time: args[5] });
      return [{ insertId: 7 + inserted }];
    }
    if (/UPDATE plans SET/i.test(sql)) return [{ affectedRows: 1 }];
    if (/DELETE FROM plans/i.test(sql)) return [{ affectedRows: 1 }];
    throw new Error('Unexpected SQL: ' + sql);
  });
});

afterEach(() => vi.useRealTimers());

describe('plan identity', () => {
  it('GET retains same-name tasks and habits without touching checks or deleting rows', async () => {
    records.push({ ...row, id: 8, time: '13:00' }, ...[9, 10].map(id => ({ ...row, type: 'habit', id })));
    expect((await listPlans(user)).map(p => p.id)).toEqual([7, 8, 9, 10]);
    expect((await listPlans(user)).map(p => p.id)).toEqual([7, 8, 9, 10]);
    expect(db.query).toHaveBeenCalledTimes(2);
    for (const [sql, values] of db.query.mock.calls) {
      expect(sql).toMatch(/^\s*SELECT/i);
      expect(sql).not.toMatch(/\b(?:INSERT|DELETE|UPDATE)\b/i);
      expect(values).toEqual([user.id]);
    }
  });

  it('creates same-name tasks, replays only the same operation, and rejects key reuse with edited fields', async () => {
    const input = { ...item, scheduledDate: day, operationId };
    expect(await createPlan(user, input)).toMatchObject({ id: 8, time: '13:00' });
    expect(await createPlan(user, input)).toMatchObject({ id: 8, time: '13:00' });
    await expect(createPlan(user, { ...input, time: '14:00' })).rejects.toMatchObject({ status: 409 });
    expect(inserted).toBe(1);
  });

  it('rejects replay after deletion instead of recreating an item or returning a namesake', async () => {
    const payload = { ...item, scheduledDate: day, operationId };
    const created = await createPlan(user, payload);
    records = [row];
    await expect(createPlan(user, payload)).rejects.toMatchObject({ status: 409 });
    expect(inserted).toBe(1);
    expect(statements(/AND p.id = /i).at(-1)?.[1]).toEqual([user.id, created.id]);
  });

  it('binds edits to the requested id and preserves a previously scheduled date', async () => {
    records = [{ ...row, scheduled_date: '2026-08-31' }];
    expect(await updatePlan(user, { id: row.id }, { ...item })).toMatchObject({ scheduledDate: '2026-08-31' });
    const [[sql, values]] = statements(/UPDATE plans SET/i);
    expect(sql).toMatch(/scheduled_date = COALESCE\(scheduled_date, \?\).*WHERE id = \? AND user_id = \?/);
    expect(values.slice(-2)).toEqual([row.id, user.id]);
  });

  it('supports older clients without operation ids, preserving both same-name records', async () => {
    expect(await createPlan(user, { ...item, scheduledDate: day })).toMatchObject({ id: 8, time: '13:00' });
  });
});

describe('one atomic intake operation', () => {
  it('locks the user and day, preserves completed items, and never repeats committed deletes or inserts', async () => {
    records.push({ ...row, id: 10, done: 1, check_date: day });
    await applyPlanBatch(user, batch);
    await applyPlanBatch(user, batch);
    expect(statements(/FROM users .*FOR UPDATE/i)).toHaveLength(2);
    expect(statements(/FROM plans p[\s\S]*FOR UPDATE/i)).toHaveLength(1);
    const deletes = statements(/DELETE FROM plans/i);
    expect(deletes).toHaveLength(1);
    expect(deletes[0][1].flat()).toEqual([user.id, day, 7]);
    expect(inserted).toBe(1);
    expect(db.commit).toHaveBeenCalledTimes(2);
    expect(db.release).toHaveBeenCalledTimes(2);
  });

  it.each([
    { items: [] }, { items: [item, { ...item, time: '24:00' }] }, { items: [item, { ...item, name: ' ' }] },
    { mode: 'append' }, { mode: 'clear' }, { expected: [] }, { day: '2026-08-31' }, { userId: 6 },
  ])('rejects invalid or stale request %j before any mutations', async patch => {
    await expect(applyPlanBatch(user, { ...batch, ...patch })).rejects.toThrow();
    expect(statements(/INSERT|DELETE\b|UPDATE plans /i)).toEqual([]);
  });

  it.each([
    [], [{ ...row, name: '已修改' }], [{ ...row, done: 1 }], [{ ...row, actual_minutes: 8 }],
    [{ ...row, check_date: '2026-08-31' }], [row, { ...row, id: 8 }],
  ])('rejects changed or protected records', async (...current) => {
    records = current;
    await expect(applyPlanBatch(user, batch)).rejects.toMatchObject({ status: 409 });
    expect(db.rollback).toHaveBeenCalledTimes(1);
    expect(statements(/INSERT|DELETE\b/i)).toEqual([]);
  });

  it('rolls back earlier writes if a later insert fails and never records a receipt', async () => {
    const perform = db.query.getMockImplementation()!;
    db.query.mockImplementation((sql, params) => {
      if (/INSERT INTO plans /i.test(sql) && inserted === 1) throw new Error('second insert failed');
      return perform(sql, params);
    });
    await expect(applyPlanBatch(user, { ...batch, items: [item, item] })).rejects.toThrow('second insert failed');
    expect(statements(/DELETE FROM plans/i)).toHaveLength(1);
    expect(db.rollback).toHaveBeenCalledTimes(1);
    expect(db.commit).not.toHaveBeenCalled();
    expect(receipt).toBeUndefined();
  });

  it('rolls back everything if recording the receipt fails', async () => {
    const perform = db.query.getMockImplementation()!;
    db.query.mockImplementation((sql, params) => {
      if (/INSERT INTO plan_operations/i.test(sql)) throw new Error('storage failure');
      return perform(sql, params);
    });
    await expect(applyPlanBatch(user, batch)).rejects.toThrow('storage failure');
    expect(db.beginTransaction).toHaveBeenCalledTimes(1);
    expect(db.rollback).toHaveBeenCalledTimes(1);
    expect(db.commit).not.toHaveBeenCalled();
    expect(db.release).toHaveBeenCalledTimes(1);
  });

  it('supports an explicitly confirmed clear without creating any plans', async () => {
    await applyPlanBatch(user, { ...batch, mode: 'clear', items: [] });
    expect(inserted).toBe(0);
    expect(statements(/DELETE FROM plans/i)).toHaveLength(1);
  });

  it('appends a full batch without deleting anything', async () => {
    await applyPlanBatch(user, { ...batch, mode: 'append', expected: [], items: [item, item] });
    expect(inserted).toBe(2);
    expect(statements(/DELETE FROM plans/i)).toHaveLength(0);
  });
});
