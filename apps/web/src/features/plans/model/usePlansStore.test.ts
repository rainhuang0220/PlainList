import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), del: vi.fn() }));
const syncFromPlans = vi.fn();

vi.mock('@/shared/api/useApi', () => ({ useApi: () => api }));
vi.mock('@/shared/notifications', () => ({ getNotificationScheduler: () => ({ syncFromPlans, clearAll: vi.fn() }) }));

import { usePlansStore } from './usePlansStore';

describe('usePlansStore add', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    syncFromPlans.mockResolvedValue(undefined);
    setActivePinia(createPinia());
  });

  it('creates a task with exactly one non-retried POST and reconciles the returned record', async () => {
    api.post.mockResolvedValueOnce({ id: 9, type: 'todo', name: '实验', time: '09:00', sortOrder: 0, scheduledDate: '2026-09-01' });
    const store = usePlansStore();

    await store.add('实验', 'todo', '09:00', '2026-09-01');

    expect(api.post).toHaveBeenCalledTimes(1);
    expect(api.post).toHaveBeenCalledWith('/plans', { operationId: expect.any(String), name: '实验', type: 'todo', time: '09:00', scheduledDate: '2026-09-01' });
    expect(store.plans).toHaveLength(1);
  });

  it('rejects a timed-out request without creating a phantom local task, so the UI can clear loading and let the user retry', async () => {
    api.post.mockRejectedValueOnce(new Error('请求超时。'));
    const store = usePlansStore();

    await expect(store.add('实验', 'habit', '09:00')).rejects.toThrow('请求超时。');

    expect(api.post).toHaveBeenCalledTimes(1);
    expect(store.plans).toEqual([]);
  });

  it('retains same-name records on load, edit and add', async () => {
    const first = { id: 1, type: 'habit', name: '实验', time: '09:00', sortOrder: 0 };
    const second = { ...first, id: 2, time: '13:00' };
    api.get.mockResolvedValueOnce([first, second]);
    api.patch.mockResolvedValueOnce({ ...first, time: '08:00' });
    api.post.mockResolvedValueOnce({ ...first, id: 3 });
    const store = usePlansStore();
    await store.fetch();
    expect(store.plans.map(p => p.id)).toEqual([1, 2]);
    await store.update(1, { time: '08:00' });
    await store.add('实验', 'habit', '09:00');
    expect(store.plans.map(p => p.id)).toEqual([1, 3, 2]);
  });

  it('reuses a timeout key only until success and drops keys on logout', async () => {
    const store = usePlansStore();
    const create = () => store.add('实验', 'habit', '09:00');
    api.post.mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce({ id: 1, type: 'habit', name: '实验', time: '09:00' })
      .mockRejectedValueOnce(new Error('timeout'))
      .mockRejectedValueOnce(new Error('timeout'));
    await expect(create()).rejects.toThrow();
    await create();
    await expect(create()).rejects.toThrow();
    store.clear();
    await expect(create()).rejects.toThrow();
    const ids = api.post.mock.calls.map(([, payload]) => payload.operationId);
    expect(ids[0]).toEqual(ids[1]);
    expect(new Set(ids).size).toBe(3);
  });

  it('lets the user explicitly submit afresh after a replay conflict', async () => {
    const store = usePlansStore();
    const create = () => store.add('实验', 'habit', '09:00');
    api.post.mockRejectedValueOnce(Object.assign(new Error('conflict'), { status: 409 }))
      .mockResolvedValueOnce({ id: 12, type: 'habit', name: '实验', time: '09:00' });
    await expect(create()).rejects.toThrow('conflict');
    expect(store.plans).toHaveLength(0);
    await create();
    expect(api.post.mock.calls[1][1].operationId).not.toEqual(api.post.mock.calls[0][1].operationId);
    expect(store.plans.map(plan => plan.id)).toEqual([12]);
  });

  it('does not overwrite a batch with a late read', async () => {
    const store = usePlansStore();
    let resolve: (rows: unknown[]) => void;
    api.get.mockReturnValueOnce(new Promise(done => { resolve = done; }));
    const pending = store.fetch();
    const item = { type: 'todo' as const, name: '实验', time: '12:00' };
    api.post.mockResolvedValueOnce([{ id: 11, ...item }]);
    await store.commitBatch({ userId: 1, mode: 'append', day: '2026-09-01', items: [item], expected: [] });
    resolve!([]);
    await pending;
    expect(store.plans.map(plan => plan.id)).toEqual([11]);
  });
});

describe('plan lifecycle', () => {
  const habit = { id: 4, name: '实验', type: 'habit' as const, time: '09:00', sortOrder: 1 };
  beforeEach(() => {
    vi.resetAllMocks();
    setActivePinia(createPinia());
  });
  it('preserves stale data and marks refresh failures without automatically requesting notifications', async () => {
    const store = usePlansStore();
    api.get.mockResolvedValueOnce([habit]).mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce([]);
    await store.fetch();
    await expect(store.fetch()).rejects.toThrow('network');
    expect(store.plans).toEqual([habit]);
    expect(store.loaded).toBe(true);
    expect(store.error).toBeTruthy();
    await store.fetch();
    expect(store.loading).toBe(false);
    expect(store.error).toBe('');
    expect(syncFromPlans).not.toHaveBeenCalled();
  });
  it('stops by day, keeps history, and can undo both a stop and an explicit removal', async () => {
    const store = usePlansStore();
    store.plans = [habit];
    api.post.mockResolvedValueOnce({ ...habit, stoppedFrom: '2026-08-12' })
      .mockResolvedValueOnce(habit).mockResolvedValueOnce(habit);
    await store.stop(4, '2026-08-12');
    expect(store.plans[0].stoppedFrom).toBe('2026-08-12');
    expect(api.del).not.toHaveBeenCalled();
    await store.restore(4, 'stopped');
    expect(store.plans).toEqual([habit]);
    await store.remove(4, 7);
    expect(api.del).toHaveBeenCalledWith('/plans/4?checkedDays=7');
    expect(store.plans).toHaveLength(0);
    await store.restore(4, 'trash');
    expect(store.plans).toEqual([habit]);
  });
});
