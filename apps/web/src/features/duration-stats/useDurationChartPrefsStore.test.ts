import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  get: vi.fn(),
  put: vi.fn(),
}));

vi.mock('@/shared/api/useApi', () => ({
  useApi: () => api,
}));

import { useDurationChartPrefsStore } from './useDurationChartPrefsStore';

describe('useDurationChartPrefsStore', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setActivePinia(createPinia());
  });

  it('loads prefs for a scope and defaults to empty', async () => {
    api.get.mockResolvedValueOnce({ hiddenPlanIds: [3], merges: [{ label: 'Study', planIds: [1, 2] }] });

    const store = useDurationChartPrefsStore();
    expect(store.getPrefs('week', '2026-W33')).toEqual({ hiddenPlanIds: [], merges: [] });

    await store.load('week', '2026-W33');

    expect(api.get).toHaveBeenCalledWith('/duration-chart-prefs?scope=week&scopeKey=2026-W33');
    expect(store.getPrefs('week', '2026-W33')).toEqual({
      hiddenPlanIds: [3],
      merges: [{ label: 'Study', planIds: [1, 2] }],
    });
  });

  it('hides, restores, merges, and unmerges with PUT', async () => {
    api.get.mockResolvedValue({ hiddenPlanIds: [], merges: [] });
    api.put.mockImplementation(async (_path: string, body: unknown) => body);

    const store = useDurationChartPrefsStore();
    await store.load('month', '2026-08');

    await store.hidePlan('month', '2026-08', 5);
    expect(store.getPrefs('month', '2026-08').hiddenPlanIds).toEqual([5]);
    expect(api.put).toHaveBeenLastCalledWith(
      '/duration-chart-prefs?scope=month&scopeKey=2026-08',
      { hiddenPlanIds: [5], merges: [] },
    );

    await store.restorePlan('month', '2026-08', 5);
    expect(store.getPrefs('month', '2026-08').hiddenPlanIds).toEqual([]);

    await store.mergePlans('month', '2026-08', 'Focus', [1, 2]);
    expect(store.getPrefs('month', '2026-08').merges).toEqual([{ label: 'Focus', planIds: [1, 2] }]);

    await store.unmerge('month', '2026-08', 0);
    expect(store.getPrefs('month', '2026-08').merges).toEqual([]);
  });

  it('hidePlan without prior load GETs then PUTs merged with server prefs', async () => {
    api.get.mockResolvedValueOnce({
      hiddenPlanIds: [3],
      merges: [{ label: 'Study', planIds: [1, 2] }],
    });
    api.put.mockImplementation(async (_path: string, body: unknown) => body);

    const store = useDurationChartPrefsStore();
    expect(store.getPrefs('week', '2026-W33')).toEqual({ hiddenPlanIds: [], merges: [] });

    await store.hidePlan('week', '2026-W33', 9);

    expect(api.get).toHaveBeenCalledWith('/duration-chart-prefs?scope=week&scopeKey=2026-W33');
    expect(api.put).toHaveBeenCalledWith(
      '/duration-chart-prefs?scope=week&scopeKey=2026-W33',
      {
        hiddenPlanIds: [3, 9],
        merges: [{ label: 'Study', planIds: [1, 2] }],
      },
    );
    expect(store.getPrefs('week', '2026-W33')).toEqual({
      hiddenPlanIds: [3, 9],
      merges: [{ label: 'Study', planIds: [1, 2] }],
    });
  });
});

describe('per-scope preference changes', () => {
  const key = '2026-W33';
  const server = { hiddenPlanIds: [], merges: [], version: 4 };
  beforeEach(() => {
    setActivePinia(createPinia());
    api.get.mockReset().mockResolvedValue(server);
    api.put.mockReset().mockImplementation(async (_path, body) => ({ ...body, version: body.version + 1 }));
  });

  it('serializes reads and edits within a scope using each newly returned version', async () => {
    const store = useDurationChartPrefsStore();
    await Promise.all([store.hidePlan('week', key, 1), store.hidePlan('week', key, 2), store.restorePlan('week', key, 1)]);
    expect(api.get).toHaveBeenCalledTimes(1);
    expect(api.put.mock.calls.map(([,body]) => [body.hiddenPlanIds, body.version])).toEqual([
      [[1], 4], [[1, 2], 5], [[2], 6],
    ]);
    expect(store.getPrefs('week', key).hiddenPlanIds).toEqual([2]);
  });

  it('refreshes conflicts before processing the next action and keeps other scopes independent', async () => {
    const store = useDurationChartPrefsStore();
    await store.load('week', key);
    const conflict = Object.assign(new Error('conflict'), { status: 409 });
    api.put.mockRejectedValueOnce(conflict);
    api.get.mockResolvedValueOnce({ ...server, version: 5, hiddenPlanIds: [3] });
    const first = store.hidePlan('week', key, 1);
    const second = store.hidePlan('week', key, 2);
    await expect(first).rejects.toBe(conflict);
    await second;
    expect(api.put.mock.calls[1][1]).toEqual({ ...server, version: 5, hiddenPlanIds: [3, 2] });
    expect(store.getPrefs('week', key).hiddenPlanIds).toEqual([3, 2]);
  });

  it('removes the intended merge even when another removal shifts its index', async () => {
    const store = useDurationChartPrefsStore();
    api.get.mockResolvedValueOnce({ ...server, merges: [
      { label: '1', planIds: [1,2] }, { label: '2', planIds: [3,4] }, { label: '3', planIds: [5,6] },
    ] });
    await store.load('week', key);
    await Promise.all([store.unmerge('week', key, 0), store.unmerge('week', key, 1)]);
    expect(store.getPrefs('week', key).merges).toEqual([{ label: '3', planIds: [5,6] }]);
    await store.mergePlans('week', key, 'new', [5,6,7]);
    expect(store.getPrefs('week', key).merges).toEqual([{ label: 'new', planIds: [5,6,7] }]);
  });

  it('invalidates in-flight reads and queued writes on account changes without blocking another scope', async () => {
    const store = useDurationChartPrefsStore();
    let finish!: (value: unknown) => void;
    api.get.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const old = store.hidePlan('week', key, 1);
    const queued = store.hidePlan('week', key, 2);
    await store.hidePlan('year', '2026', 8);
    expect(store.getPrefs('year', '2026').hiddenPlanIds).toEqual([8]);
    store.clear();
    finish(server);
    await Promise.allSettled([old, queued]);
    expect(api.put).toHaveBeenCalledTimes(1);
    expect(store.byKey).toEqual({});
  });
});
