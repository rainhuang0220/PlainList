import { beforeEach, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { nextTick } from 'vue';
import { useReminders } from './useReminders';

const mock = vi.hoisted(() => ({
  keys: new Map<string, string>(),
  clearAll: vi.fn(), syncFromPlans: vi.fn(), requestPermission: vi.fn(), fetchRange: vi.fn(),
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
  mock.requestPermission.mockResolvedValue(true);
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
