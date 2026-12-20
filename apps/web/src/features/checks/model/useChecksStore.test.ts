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

import { usePlansStore } from '@/features/plans/model/usePlansStore';
import { useChecksStore } from './useChecksStore';

describe('useChecksStore setCheck', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setActivePinia(createPinia());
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
  beforeEach(() => {
    vi.resetAllMocks();
    setActivePinia(createPinia());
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
