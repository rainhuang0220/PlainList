import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  get: vi.fn(),
  put: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
  del: vi.fn(),
}));

vi.mock('@/shared/api/useApi', () => ({
  useApi: () => api,
}));

vi.mock('@/shared/notifications', () => ({
  getNotificationScheduler: () => ({
    syncFromPlans: vi.fn().mockResolvedValue(undefined),
  }),
}));

import { useAuthStore } from '@/features/auth/model/useAuthStore';
import { usePlansStore } from '@/features/plans/model/usePlansStore';
import { useChecksStore } from './useChecksStore';

describe('useChecksStore setCheck', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    setActivePinia(createPinia());
    api.get.mockResolvedValueOnce({});
    await useChecksStore().fetchRange('2026-08-12', '2026-08-12');
  });

  it('applies returned CheckDayState after successful PUT', async () => {
    api.put.mockResolvedValueOnce({ done: true, actualMinutes: 30 });

    const plans = usePlansStore();
    plans.plans = [
      {
        id: 7,
        type: 'todo',
        name: 'Task',
        time: '09:00',
        sortOrder: 0,
        durationMinutes: 30,
        scheduledDate: '2026-08-12',
      },
    ];

    const store = useChecksStore();
    await store.setCheck(7, '2026-08-12', { done: true });

    expect(api.put).toHaveBeenCalledWith('/checks', {
      planId: 7,
      date: '2026-08-12',
      done: true,
    });
    expect(store.checks['7']['2026-08-12']).toEqual({ done: true, actualMinutes: 30 });
  });

  it('optimistically uses plan duration when become-done omits actualMinutes', async () => {
    let resolvePut!: (value: { done: boolean; actualMinutes: number | null }) => void;
    api.put.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePut = resolve;
        }),
    );

    const plans = usePlansStore();
    plans.plans = [
      {
        id: 7,
        type: 'todo',
        name: 'Task',
        time: '09:00',
        sortOrder: 0,
        durationMinutes: 40,
        scheduledDate: '2026-08-12',
      },
    ];

    const store = useChecksStore();
    const pending = store.setCheck(7, '2026-08-12', { done: true });

    expect(store.checks['7']['2026-08-12']).toEqual({ done: true, actualMinutes: 40 });

    resolvePut({ done: true, actualMinutes: 40 });
    await pending;
    expect(store.checks['7']['2026-08-12']).toEqual({ done: true, actualMinutes: 40 });
  });

  it('clears actualMinutes when undone using returned cell', async () => {
    const store = useChecksStore();
    store.checks = {
      '7': { '2026-08-12': { done: true, actualMinutes: 45 } },
    };
    api.put.mockResolvedValueOnce({ done: false, actualMinutes: null });

    await store.setCheck(7, '2026-08-12', { done: false });

    expect(store.checks['7']['2026-08-12']).toEqual({ done: false, actualMinutes: null });
  });
});

describe('cell ownership and ordering', () => {
  const day = '2026-08-12';
  const checked = { done: true, actualMinutes: 40 };
  const undone = { done: false, actualMinutes: null };
  beforeEach(async () => {
    vi.resetAllMocks();
    setActivePinia(createPinia());
    api.get.mockResolvedValueOnce({});
    await useChecksStore().fetchRange('2026-08-12', '2026-08-12');
  });

  it.each([true, false])('serializes a delayed first write (fails %s) and protects last intent from stale reads', async fails => {
    const store = useChecksStore();
    let release!: () => void;
    api.put.mockImplementationOnce(() => new Promise((resolve, reject) => {
      release = () => fails ? reject(new Error('first')) : resolve(checked);
    })).mockResolvedValueOnce(undone);
    const first = store.toggle(7, day);
    const second = store.toggle(7, day);
    expect(store.isChecked(7, day)).toBe(false);
    expect(api.put).toHaveBeenCalledTimes(1);
    api.get.mockResolvedValueOnce({ 7: { [day]: checked } });
    await store.fetchRange(day, day);
    expect(store.isChecked(7, day)).toBe(false);
    release();
    await Promise.all([first, second]);
    expect(api.put.mock.calls.map(([,body]) => body.done)).toEqual([true, false]);
    expect(store.checks[7][day]).toEqual(undone);
  });

  it('allows another cell to proceed while coalescing superseded edits for one cell', async () => {
    const store = useChecksStore();
    let release!: () => void;
    api.put.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(checked); }))
      .mockResolvedValueOnce(checked).mockResolvedValueOnce({ done: true, actualMinutes: 55 });
    const first = store.toggle(7, day);
    const middle = store.setCheck(7, day, { done: true, actualMinutes: 50 });
    const last = store.setCheck(7, day, { done: true, actualMinutes: 55 });
    await store.toggle(8, day);
    expect(api.put.mock.calls.map(([,body]) => body.planId)).toEqual([7, 8]);
    release();
    await Promise.all([first, middle, last]);
    expect(store.getActualMinutes(7, day)).toBe(55);
    expect(api.put).toHaveBeenCalledTimes(3);
  });

  it('rolls back a failed latest change to the last acknowledged value', async () => {
    const store = useChecksStore();
    api.put.mockResolvedValueOnce(checked).mockRejectedValueOnce(new Error('offline'));
    const writes = [store.toggle(7, day), store.toggle(7, day)];
    await expect(Promise.all(writes)).rejects.toThrow('offline');
    expect(store.checks[7][day]).toEqual(checked);
  });

  it('drops responses from before a write, a newer empty response, and a cleared session', async () => {
    const store = useChecksStore();
    let release!: () => void;
    const lateRead = () => {
      api.get.mockImplementationOnce(() => new Promise(resolve => {
        release = () => resolve({ 7: { [day]: checked } });
      }));
      return store.fetchRange(day, day);
    };
    const older = lateRead();
    api.get.mockResolvedValueOnce({});
    await store.fetchRange(day, day);
    release();
    await older;
    expect(store.isChecked(7, day)).toBe(false);
    const late = lateRead();
    api.put.mockResolvedValueOnce(undone);
    await store.setCheck(7, day, { done: false });
    release();
    await late;
    expect(store.isChecked(7, day)).toBe(false);
    const last = lateRead();
    store.clear();
    release();
    await last;
    expect(store.checks).toEqual({});
  });
});

describe('check read coverage', () => {
  const day = '2026-12-31', next = '2027-01-01';
  const done = { done: true, actualMinutes: 45 };
  beforeEach(() => {
    vi.resetAllMocks();
    setActivePinia(createPinia());
  });

  it('never treats an unread, cold loading or failed day as an empty baseline', async () => {
    const store = useChecksStore();
    const blocked = async () => {
      expect(store.canWrite(day)).toBe(false);
      await expect(store.setCheck(1, day, done)).rejects.toThrow('重新读取');
      await expect(store.toggle(1, day)).rejects.toThrow('重新读取');
      expect(store.checks).toEqual({});
      expect(api.put).not.toHaveBeenCalled();
    };
    expect(store.rangeStatus(day, day).state).toBe('unread');
    await blocked();
    let reject!: (reason: Error) => void;
    api.get.mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; }));
    const reading = store.fetchMonth(2026, 12);
    expect(store.rangeStatus(day, day).state).toBe('loading');
    await blocked();
    reject(new Error('503'));
    await expect(reading).rejects.toThrow('503');
    expect(store.rangeStatus(day, day)).toMatchObject({ state: 'failed', hasData: false, updatedAt: null });
    await blocked();
    api.get.mockResolvedValueOnce({});
    await store.fetchRange(day, day);
    expect(store.canWrite(day)).toBe(true);
    expect(store.rangeStatus('2026-12-01', day).state).toBe('failed');
  });

  it('keeps the cached timestamp on a failed refresh, then ignores a superseded failure', async () => {
    const store = useChecksStore();
    api.get.mockResolvedValueOnce({ 1: { [day]: done } }).mockRejectedValueOnce(new Error('503'));
    await store.fetchRange(day, next);
    const cached = store.rangeStatus(day, next).updatedAt;
    expect(cached).toBeTypeOf('number');
    await expect(store.fetchRange(day, next)).rejects.toThrow('503');
    expect(store.rangeStatus(day, next)).toMatchObject({ state: 'stale', hasData: true, updatedAt: cached });
    expect(store.getActualMinutes(1, day)).toBe(45);
    await expect(store.toggle(1, day)).rejects.toThrow();
    let reject!: (reason: Error) => void;
    api.get.mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; })).mockResolvedValueOnce({});
    const late = store.fetchRange(day, next);
    expect(store.canWrite(day)).toBe(false);
    await store.fetchRange(day, day);
    reject(new Error('late'));
    await expect(late).rejects.toThrow('late');
    expect(store.rangeStatus(day, day).state).toBe('ready');
    expect(store.rangeStatus(next, next).state).toBe('stale');
    expect(store.isChecked(1, day)).toBe(false);
    expect(api.put).not.toHaveBeenCalled();
  });

  it('keeps a failed newer day read stale when an older year arrives, then clears coverage on logout', async () => {
    const store = useChecksStore();
    let finish!: () => void;
    api.get.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ 1: { [day]: done } });
    })).mockRejectedValueOnce(new Error('503'));
    const year = store.fetchRange('2026-01-01', day);
    await expect(store.fetchRange(day, day)).rejects.toThrow('503');
    finish();
    await year;
    expect(store.rangeStatus(day, day).state).toBe('stale');
    expect(store.canWrite('2026-12-30')).toBe(true);
    store.clear();
    expect(store.rangeStatus(day, day).state).toBe('unread');
    expect(store.canWrite('2026-12-30')).toBe(false);
  });

  it('handles sparse multi-year ranges and an intervening failed leap day without losing either side', async () => {
    const store = useChecksStore();
    api.get.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({});
    await store.fetchRange(day, '9999-12-31');
    await expect(store.fetchRange('2028-02-29', '2028-02-29')).rejects.toThrow();
    expect(store.rangeStatus(day, '2028-02-28').state).toBe('ready');
    expect(store.rangeStatus('2028-03-01', '9999-12-31').state).toBe('ready');
    expect(store.rangeStatus(day, '9999-12-31').state).toBe('stale');
    await store.fetchRange('2028-02-28', '2028-03-01');
    expect(store.rangeStatus(day, '9999-12-31').state).toBe('ready');
    expect(store.rangeStatus('2026-12-30', next).state).toBe('unread');
  });

  it('isolates the baseline and pending responses when a session changes in the same Pinia', async () => {
    const store = useChecksStore();
    let finish!: () => void;
    api.get.mockResolvedValueOnce({}).mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ 1: { [day]: done } });
    }));
    await store.fetchRange(day, next);
    const pending = store.fetchRange(day, next);
    useAuthStore().sessionVersion++;
    finish();
    await pending;
    expect(store.rangeStatus(day, next).state).toBe('unread');
    expect(store.checks).toEqual({});
    await expect(store.toggle(1, day)).rejects.toThrow();
  });
});
