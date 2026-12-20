import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { toDateKey } from '@plainlist/shared';
import { useAiIntakeStore } from './useAiIntakeStore';
import { usePlansStore } from '@/features/plans/model/usePlansStore';
import { useChecksStore } from '@/features/checks/model/useChecksStore';

const api = vi.hoisted(() => ({ post: vi.fn(), del: vi.fn() }));
const auth = vi.hoisted(() => ({ userId: 5, sessionVersion: 1 }));
vi.mock('@/shared/api/useApi', () => ({ useApi: () => api }));
vi.mock('@/features/auth/model/useAuthStore', () => ({ useAuthStore: () => auth }));
vi.mock('@/shared/notifications', () => ({
  getNotificationScheduler: () => ({ syncFromPlans: async () => {}, clearAll: async () => {} }),
}));

const command = '清空今天的任务';
const tentative = { clearTodayTodos: true, matchedText: command };
const day = '2026-09-01';
const item = { name: '实验', type: 'todo' as const, time: '13:00', why: '14:00' };
const existing = { name: '旧任务', type: 'todo' as const, time: '10:00', scheduledDate: day, sortOrder: 0, id: 7 };

async function preview(items: Array<{ name: string; type: "habit" | "todo"; time: string; why?: string }> = [item], text = items.length ? command + '，再加实验' : command) {
  api.post.mockResolvedValueOnce({ items, directives: tentative });
  const intake = useAiIntakeStore();
  await intake.parse(text, day);
  return intake;
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 8, 1, 12));
  setActivePinia(createPinia());
  auth.userId = 5;
  auth.sessionVersion = 1;
  usePlansStore().plans = [
    existing, { ...existing, id: 8 }, { ...existing, id: 9, scheduledDate: '2026-08-31' },
    { ...existing, id: 10, type: 'habit' },
  ];
  useChecksStore().checks = { '8': { [day]: { done: true } } };
});

afterEach(() => { vi.useRealTimers(); });

describe('intake confirmation', () => {
  it('always defaults to append, including explicit clear commands', async () => {
    const intake = await preview();
    expect(intake.clearTodos).toBe(false);
    const ask = vi.fn();
    api.post.mockResolvedValueOnce([]);
    await intake.commit(ask);
    expect(ask).not.toHaveBeenCalled();
    expect(api.post).toHaveBeenLastCalledWith('/plans/batch', expect.objectContaining({
      mode: 'append', day, userId: 5, expected: [],
      items: [{ name: item.name, type: 'todo', time: '13:00', durationMinutes: 60 }],
    }));
  });

  it('requires confirmation of only the exact unfinished items and supports cancellation', async () => {
    const intake = await preview();
    intake.setClearTodos(true);
    expect(intake.completedCount).toBe(1);
    const confirm = vi.fn(() => false);
    await intake.commit(confirm);
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({
      mode: 'replace', day, expected: [{ id: 7, name: '旧任务', time: '10:00', description: null, durationMinutes: null }],
    }));
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(api.del).not.toHaveBeenCalled();
    expect(intake.drafts).toHaveLength(1);
  });

  it.each(['invalid', 'removed', 'account', 'session', 'day', 'checked', 'edited', 'new'])(
    'refuses a stale or invalid replacement before confirming — %s', async reason => {
      const intake = await preview([item, item]);
      intake.setClearTodos(true);
      if (reason === 'invalid') intake.updateDraft(intake.drafts[1].draftId, { time: '25:00' });
      if (reason === 'removed') intake.drafts.forEach(draft => intake.removeDraft(draft.draftId));
      if (reason === 'account') auth.userId++;
      if (reason === 'session') auth.sessionVersion++;
      if (reason === 'day') vi.setSystemTime(new Date(2026, 8, 2));
      if (reason === 'checked') useChecksStore().checks['7'] = { [day]: { done: true } };
      if (reason === 'edited') usePlansStore().plans[0] = { ...existing, time: '13:15' };
      if (reason === 'new') usePlansStore().plans.push({ ...existing, id: 15 });
      const confirm = vi.fn(() => true);
      await expect(intake.commit(confirm)).rejects.toThrow();
      expect(confirm).not.toHaveBeenCalled();
      expect(api.post).toHaveBeenCalledTimes(1);
    },
  );

  it('revalidates after confirmation in case midnight passed', async () => {
    const intake = await preview();
    intake.setClearTodos(true);
    await expect(intake.commit(() => {
      vi.setSystemTime(new Date(2026, 8, 2));
      return true;
    })).rejects.toThrow();
    expect(api.post).toHaveBeenCalledTimes(1);
  });

  it('retains drafts on failure and uses the same operation id for an identical retry', async () => {
    const intake = await preview();
    intake.setClearTodos(true);
    api.post.mockRejectedValueOnce(new Error('timeout')).mockResolvedValueOnce([{ ...existing, id: 11 }]);
    await expect(intake.commit(() => true)).rejects.toThrow('timeout');
    expect(usePlansStore().plans).toHaveLength(4);
    expect(intake.drafts).toHaveLength(1);
    await intake.commit(() => true);
    const [first, retry] = api.post.mock.calls.slice(1);
    expect(first).toEqual(retry);
    expect(first[1].operationId).toBeTruthy();
    expect(usePlansStore().plans.map(plan => plan.id)).toEqual([11]);
    expect(api.del).not.toHaveBeenCalled();
  });

  it('does not turn a failed extraction into a clear-only request', async () => {
    const intake = await preview([], command + '，再加实验');
    intake.setClearTodos(true);
    await expect(intake.commit(() => true)).rejects.toThrow();
    expect(api.post).toHaveBeenCalledTimes(1);
  });

  it('allows an explicit, confirmed clear-only operation', async () => {
    const intake = await preview([]);
    intake.setClearTodos(true);
    api.post.mockResolvedValueOnce([]);
    await intake.commit(() => true);
    expect(api.post).toHaveBeenLastCalledWith('/plans/batch', expect.objectContaining({ mode: 'clear', items: [] }));
  });

  it('ignores a late parse after reset', async () => {
    let resolve: (value: unknown) => void;
    api.post.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    const store = useAiIntakeStore();
    const pending = store.parse(command, toDateKey(new Date()));
    store.reset();
    resolve!({ items: [item], directives: tentative });
    await pending;
    expect(store.drafts).toEqual([]);
    expect(store.clearDirective).toBeNull();
  });

  it('prevents a replacement consisting only of a duplicate habit unless explicitly kept', async () => {
    const intake = await preview([{ type: 'habit', name: existing.name, time: existing.time }]);
    intake.setClearTodos(true);
    const confirm = vi.fn(() => true);
    await expect(intake.commit(confirm)).rejects.toThrow();
    expect(confirm).not.toHaveBeenCalled();
    expect(intake.duplicateHabitCount).toBe(1);
    intake.keepDuplicateHabits = true;
    api.post.mockResolvedValueOnce([]);
    await intake.commit(confirm);
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({
      mode: 'replace', items: [{ type: 'habit', name: existing.name, time: existing.time }],
    }));
  });

  it('keeps a same-name habit at another time and skips only exact duplicates by default', async () => {
    const intake = await preview([
      { type: 'habit', name: existing.name, time: '13:00' },
      { type: 'habit', name: existing.name, time: existing.time },
    ]);
    api.post.mockResolvedValueOnce([]);
    await intake.commit(() => true);
    expect(api.post).toHaveBeenLastCalledWith('/plans/batch', expect.objectContaining({
      mode: 'append', items: [{ type: 'habit', name: existing.name, time: '13:00' }],
    }));
  });

  it('blocks concurrent submissions until the first batch finishes', async () => {
    const intake = await preview();
    const confirm = vi.fn(() => true);
    intake.setClearTodos(true);
    let resolve: (rows: unknown[]) => void;
    api.post.mockReturnValueOnce(new Promise(done => { resolve = done; }));
    const first = intake.commit(confirm);
    expect(await intake.commit(confirm)).toBe(false);
    resolve!([]);
    expect(await first).toBe(true);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(api.post).toHaveBeenCalledTimes(2);
  });
});

it('cancels the actual parse transport and ignores its late result', async () => {
  let finish!: (response: object) => void;
  api.post.mockImplementationOnce(() => new Promise(r => { finish = r; }));
  const store = useAiIntakeStore();
  const active = store.parse(command, day);
  const signal = api.post.mock.calls[0][2];
  store.cancelParse();
  expect(signal.aborted).toBe(true);
  expect(store.loading).toBe(false);
  finish({ items: [item] });
  await active;
  expect(store.drafts).toEqual([]);
});

it('does not deduplicate a new habit against a stopped habit', async () => {
  const plans = usePlansStore();
  plans.plans = [{ ...existing, type: 'habit', scheduledDate: null, stoppedFrom: day }];
  const store = await preview([{ name: existing.name, time: existing.time, type: 'habit' }]);
  expect(store.duplicateHabitCount).toBe(0);
});

it('shows a retryable failure on the current batch instead of losing draft edits', async () => {
  const store = await preview();
  api.post.mockRejectedValueOnce(new Error('offline'));
  await expect(store.commit(() => true)).rejects.toThrow('offline');
  expect(store.error).toContain('offline');
  expect(store.drafts[0].name).toBe(item.name);
});

it('shares the normalized schedule with the submitted payload including edits and conflicts', async () => {
  api.post.mockResolvedValueOnce({ items: [
    { name: '复习', type: 'todo', time: '09:45', note: '连续两小时' },
    { name: '讨论', type: 'todo', time: '11:00', why: '11:15' },
  ] });
  const intake = useAiIntakeStore();
  await intake.parse('复习和讨论', day);
  expect(intake.previewRows[0].slot).toMatchObject({ start: '09:45', durationMinutes: 120, dateKey: day });
  expect(intake.previewRows[0].conflict).toBeTruthy();
  expect(intake.previewRows[1].conflict).toBe('复习');
  intake.updateDraft(intake.drafts[0].draftId, { durationMinutes: 15 });
  expect(intake.previewRows[0].conflict).toBeUndefined();
  intake.updateDraft(intake.drafts[1].draftId, { time: '23:55' });
  expect(intake.previewRows[1].slot).toMatchObject({ durationMinutes: 15, end: '00:10', crossesMidnight: true });
  api.post.mockResolvedValueOnce([]);
  await intake.commit(() => true);
  expect(api.post).toHaveBeenLastCalledWith('/plans/batch', expect.objectContaining({
    day, mode: 'append', items: [
      { name: '复习', type: 'todo', time: '09:45', durationMinutes: 15 },
      { name: '讨论', type: 'todo', time: '23:55', durationMinutes: 15 },
    ],
  }));
});

it('excludes removed tasks and skipped duplicates from preview conflicts', async () => {
  usePlansStore().plans = [existing];
  const intake = await preview([{ ...item, time: existing.time }]);
  expect(intake.previewRows[0].conflict).toBe(existing.name);
  intake.setClearTodos(true);
  expect(intake.previewRows[0].conflict).toBeUndefined();
  usePlansStore().plans.push({ ...existing, id: 10, type: 'habit' });
  await preview([{ type: 'habit', time: existing.time, name: existing.name }]);
  expect(intake.previewRows[0].skipped).toBe(true);
  intake.keepDuplicateHabits = true;
  expect(intake.previewRows[0].skipped).toBe(false);
});
