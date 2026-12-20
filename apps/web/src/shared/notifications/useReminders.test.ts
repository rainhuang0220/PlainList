import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { nextTick } from 'vue';
import { useReminders } from './useReminders';

const mock = vi.hoisted(() => ({
  keys: new Map<string, string>(),
  clearAll: vi.fn(), syncFromPlans: vi.fn(), requestPermission: vi.fn(), checkPermission: vi.fn(), fetchRange: vi.fn(),
}));
vi.mock('@capacitor/preferences', () => ({
  Preferences: {
    get: async ({ key }: { key: string }) => ({ value: mock.keys.get(key) }),
    set: async ({ key, value }: { key: string; value: string }) => mock.keys.set(key, value),
    remove: async ({ key }: { key: string }) => mock.keys.delete(key),
  },
}));
vi.mock('@/shared/platform', () => ({ isNativePlatform: () => true }));
vi.mock('./localScheduler', () => ({ localScheduler: mock }));
vi.mock('@/features/plans/model/usePlansStore', () => ({ usePlansStore: () => ({
  plans: [{ type: 'todo', scheduledDate: '2099-01-01', id: 7, name: 'example', time: '18:00' }],
}) }));
vi.mock('@/features/checks/model/useChecksStore', () => ({ useChecksStore: () => ({
  fetchRange: mock.fetchRange, isChecked: () => true,
}) }));

beforeEach(() => {
  setActivePinia(createPinia());
  mock.keys.clear();
  vi.clearAllMocks();
  vi.stubGlobal('window', new EventTarget());
  mock.checkPermission.mockResolvedValue('prompt');
  mock.requestPermission.mockResolvedValue('granted');
});

afterEach(() => vi.unstubAllGlobals());

it('waits past the prompt timeout and handles duplicate grant callbacks once', async () => {
  const reminders = useReminders();
  await reminders.restore(7);
  mock.requestPermission.mockResolvedValueOnce('timeout');
  await reminders.toggle();
  expect(reminders.message).toContain('超时');
  expect(reminders.waiting).toBe(true);
  expect(mock.keys.size).toBe(0);
  const finish = mock.requestPermission.mock.calls[0][0];
  await Promise.all([finish('granted'), finish('granted')]);
  expect(reminders.enabled).toBe(true);
  expect(reminders.waiting).toBe(false);
  expect(mock.fetchRange).toHaveBeenCalledTimes(1);
  expect(mock.syncFromPlans).toHaveBeenCalledTimes(1);
});

it('allows a user to grant in settings after a fresh opt-in but never after a dismissal', async () => {
  const reminders = useReminders();
  await reminders.restore(7);
  mock.requestPermission.mockResolvedValueOnce('denied');
  await reminders.toggle();
  expect(reminders.message).toContain('拒绝');
  window.dispatchEvent(new Event('plainlist:resume'));
  expect(mock.checkPermission).toHaveBeenCalledTimes(1);
  mock.checkPermission.mockResolvedValueOnce('denied');
  await reminders.toggle();
  expect(reminders.waiting).toBe(true);
  expect(reminders.message).toContain('系统设置');
  mock.checkPermission.mockResolvedValue('granted');
  window.dispatchEvent(new Event('plainlist:resume'));
  window.dispatchEvent(new Event('focus'));
  await vi.waitFor(() => expect(reminders.enabled).toBe(true));
  expect(mock.syncFromPlans).toHaveBeenCalledTimes(1);
  expect(mock.requestPermission).toHaveBeenCalledTimes(1);
});

it.each(['cancel', 'switch', 'return'])('ignores a late grant after %s', async action => {
  const reminders = useReminders();
  await reminders.restore(7);
  mock.requestPermission.mockResolvedValueOnce('timeout');
  await reminders.toggle();
  const finish = mock.requestPermission.mock.calls[0][0];
  if (action === 'cancel') await reminders.toggle();
  else {
    await reminders.detach(7);
    await reminders.restore(action === 'return' ? 7 : 8);
  }
  await finish('granted');
  expect(reminders.waiting).toBe(false);
  expect(reminders.enabled).toBe(false);
  expect(mock.keys.size).toBe(0);
  expect(mock.syncFromPlans).not.toHaveBeenCalled();
});

it('restoration never prompts, and a cold 401 can revoke the last scheduled owner', async () => {
  const reminders = useReminders();
  await reminders.restore(7);
  expect(mock.requestPermission).not.toHaveBeenCalled();
  await reminders.toggle();
  await nextTick();
  expect(mock.syncFromPlans).toHaveBeenCalledWith([expect.objectContaining({ done: true })], 7);
  setActivePinia(createPinia());
  mock.clearAll.mockClear();
  await useReminders().detach(null);
  expect(mock.clearAll).toHaveBeenCalledWith(7);
  expect(mock.keys.get('plainlist.reminders.7')).toBe('on');
});

it('failed startup cannot grant future opt-in and failed cancellation never silently re-enables', async () => {
  const reminders = useReminders();
  await reminders.restore(7);
  mock.fetchRange.mockRejectedValueOnce(new Error('offline'));
  await reminders.toggle();
  expect(reminders.enabled).toBe(false);
  expect(mock.keys.get('plainlist.reminders.7')).toBeUndefined();
  await reminders.toggle();
  expect(reminders.enabled).toBe(true);
  mock.clearAll.mockRejectedValueOnce(new Error('native failure'));
  await reminders.toggle();
  expect(mock.keys.get('plainlist.reminders.7')).toBeUndefined();
  expect(reminders.message).toBeTruthy();
  setActivePinia(createPinia());
  mock.clearAll.mockClear();
  await useReminders().restore(8);
  expect(mock.clearAll).toHaveBeenCalledWith(7);
  expect(useReminders().enabled).toBe(false);
});
