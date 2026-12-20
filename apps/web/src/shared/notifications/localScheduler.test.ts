import { afterEach, expect, it, vi } from 'vitest';
import { localScheduler } from './localScheduler';
const native = vi.hoisted(() => ({
  checkPermissions: vi.fn(), getPending: vi.fn().mockResolvedValue({ notifications: [] }),
  cancel: vi.fn(), schedule: vi.fn(), requestPermissions: vi.fn(),
  getDeliveredNotifications: vi.fn().mockResolvedValue({ notifications: [] }),
  removeDeliveredNotifications: vi.fn(),
}));
vi.mock('@capacitor/local-notifications', () => ({ LocalNotifications: native }));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it.each([5000, 20000])('keeps an Android permission response after %i ms', async delay => {
  vi.useFakeTimers();
  vi.stubGlobal('window', { setTimeout, clearTimeout });
  native.requestPermissions.mockImplementationOnce(() => new Promise(resolve =>
    setTimeout(() => resolve({ display: 'granted' }), delay)));
  const late = vi.fn();
  const result = localScheduler.requestPermission(late);
  await vi.advanceTimersByTimeAsync(delay);
  expect(await result).toBe(delay > 15000 ? 'timeout' : 'granted');
  if (delay > 15000) expect(late).toHaveBeenCalledWith('granted');
  else expect(late).not.toHaveBeenCalled();
});

it('distinguishes denial, dismissal and plugin errors without prompting on a recheck', async () => {
  vi.stubGlobal('window', { setTimeout, clearTimeout });
  native.requestPermissions.mockClear();
  native.checkPermissions.mockRejectedValueOnce(new Error('plugin unavailable'));
  expect(await localScheduler.checkPermission()).toBe('error');
  expect(native.requestPermissions).not.toHaveBeenCalled();
  for (const display of ['denied', 'prompt']) {
    native.requestPermissions.mockResolvedValueOnce({ display });
    expect(await localScheduler.requestPermission(vi.fn())).toBe(display);
  }
});

it('a delayed permission result cannot re-schedule old reminders after logout', async () => {
  vi.stubGlobal('window', { setTimeout, clearTimeout });
  let grant!: () => void;
  native.checkPermissions.mockImplementationOnce(() => new Promise(r => {
    grant = () => r({ display: 'granted' });
  }));
  const pending = localScheduler.syncFromPlans([{ id: 3, name: 'alice', type: 'habit', time: '10:30' }], 8);
  await localScheduler.clearAll(8);
  grant();
  await pending;
  expect(native.schedule).not.toHaveBeenCalled();
  expect(native.getPending).toHaveBeenCalledTimes(1);
});

it('changes only this owner’s delta and never prompts in the background', async () => {
  vi.stubGlobal('window', { setTimeout, clearTimeout });
  native.checkPermissions.mockResolvedValue({ display: 'granted' });
  native.cancel.mockResolvedValue({});
  native.schedule.mockResolvedValue({});
  const plan = { id: 42, name: 'A', time: '09:00', type: 'todo' as const, scheduledDate: '2099-01-01' };
  const current = { id: 100042, body: 'A', extra: { userId: 8, planId: 42, group: 'plainlist.reminders.8', at: new Date(2099, 0, 1, 9).getTime() } };
  native.getPending.mockResolvedValue({ notifications: [
    current, { id: 20 }, { id: 100022, extra: { userId: 9, planId: 22 } },
    { id: 100045, extra: { userId: 8, planId: 45 } },
  ] });
  await localScheduler.syncFromPlans([plan, { ...plan, id: 44 }], 8);
  expect(native.cancel).toHaveBeenCalledWith({ notifications: [{ id: 100045 }] });
  expect(native.schedule).toHaveBeenCalledWith({ notifications: [expect.objectContaining({
    id: 100044, group: 'plainlist.reminders.8',
  })] });
  const ask = vi.spyOn(localScheduler, 'requestPermission');
  native.checkPermissions.mockResolvedValue({ display: 'prompt' });
  await expect(localScheduler.syncFromPlans([plan], 8)).rejects.toThrow('允许通知');
  expect(ask).not.toHaveBeenCalled();
});

it('clears only delivered reminders identified by Android group or iOS extra', async () => {
  vi.stubGlobal('window', { setTimeout, clearTimeout });
  const android = { id: 100007, group: 'plainlist.reminders.8', tag: 'example' };
  const ios = { id: 100008, extra: { userId: 8, planId: 8 } };
  native.getDeliveredNotifications.mockResolvedValueOnce({ notifications: [
    android, ios, { ...android, group: 'plainlist.reminders.9' },
    { ...ios, extra: { userId: 7, planId: 8 } }, { ...ios, id: 4 }, { id: 100007 },
  ] });
  await localScheduler.clearAll(8);
  expect(native.removeDeliveredNotifications).toHaveBeenCalledWith({ notifications: [android, ios] });
});

it('a timed-out native schedule must settle before the logout cancellation runs', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('window', { setTimeout, clearTimeout });
  try {
    native.checkPermissions.mockResolvedValue({ display: 'granted' });
    const pending = { id: 100072, extra: { userId: 9, planId: 72 } };
    native.getPending.mockResolvedValueOnce({ notifications: [] }).mockResolvedValue({ notifications: [pending] });
    let finish!: () => void;
    native.schedule.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    const scheduled = localScheduler.syncFromPlans([
      { id: 72, name: 'Example', type: 'todo', time: '12:00', scheduledDate: '2099-01-01' },
    ], 9);
    const timedOut = expect(scheduled).rejects.toThrow('timed out');
    await vi.advanceTimersByTimeAsync(8050);
    await timedOut;
    native.cancel.mockClear();
    const cleared = localScheduler.clearAll(9);
    await vi.advanceTimersByTimeAsync(1);
    expect(native.cancel).not.toHaveBeenCalled();
    finish();
    await cleared;
    expect(native.cancel).toHaveBeenCalledWith({ notifications: [{ id: 100072 }] });
  } finally {
    vi.useRealTimers();
  }
});
