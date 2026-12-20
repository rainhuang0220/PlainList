import { afterEach, expect, it, vi } from 'vitest';
import { localScheduler } from './localScheduler';
const native = vi.hoisted(() => ({
  checkPermissions: vi.fn(), getPending: vi.fn().mockResolvedValue({ notifications: [] }),
  cancel: vi.fn(), schedule: vi.fn(),
}));
vi.mock('@capacitor/local-notifications', () => ({ LocalNotifications: native }));
afterEach(() => vi.unstubAllGlobals());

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
  const current = { id: 100042, body: 'A', extra: { userId: 8, planId: 42, at: new Date(2099, 0, 1, 9).getTime() } };
  native.getPending.mockResolvedValue({ notifications: [
    current, { id: 20 }, { id: 100022, extra: { userId: 9, planId: 22 } },
    { id: 100045, extra: { userId: 8, planId: 45 } },
  ] });
  await localScheduler.syncFromPlans([plan, { ...plan, id: 44 }], 8);
  expect(native.cancel).toHaveBeenCalledWith({ notifications: [{ id: 100045 }] });
  expect(native.schedule).toHaveBeenCalledWith({ notifications: [expect.objectContaining({ id: 100044 })] });
  const ask = vi.spyOn(localScheduler, 'requestPermission');
  native.checkPermissions.mockResolvedValue({ display: 'prompt' });
  await expect(localScheduler.syncFromPlans([plan], 8)).rejects.toThrow('允许通知');
  expect(ask).not.toHaveBeenCalled();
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
