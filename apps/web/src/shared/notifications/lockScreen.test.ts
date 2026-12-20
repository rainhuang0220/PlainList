import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { localScheduler } from './localScheduler';
import { setBusinessZone } from '../clock/businessTime';

const native = vi.hoisted(() => ({
  checkPermissions: vi.fn().mockResolvedValue({ display: 'granted' }),
  getPending: vi.fn(), schedule: vi.fn(), cancel: vi.fn(),
  getDeliveredNotifications: vi.fn().mockResolvedValue({ notifications: [] }),
}));
const android = vi.hoisted(() => vi.fn(() => true));
vi.mock('@capacitor/local-notifications', () => ({ LocalNotifications: native }));
vi.mock('../platform', () => ({ isAndroid: android }));

const plan = { id: 207, name: '散步', time: '23:59', scheduledDate: '2026-12-20', type: 'todo' as const };
const at = Date.parse('2026-12-20T23:59:00+08:00');
const legacy = {
  id: 100207, body: plan.name,
  extra: { userId: 74, planId: 207, group: 'plainlist.reminders.74', at },
};
const current = { ...legacy, extra: { ...legacy.extra, allowWhileIdle: true } };
const sync = () => localScheduler.syncFromPlans([plan], 74);

beforeEach(() => {
  vi.clearAllMocks();
  native.checkPermissions.mockReset().mockResolvedValue({ display: 'granted' });
  native.getDeliveredNotifications.mockReset().mockResolvedValue({ notifications: [] });
  vi.useFakeTimers();
  vi.stubGlobal('window', { setTimeout, clearTimeout });
  setBusinessZone('Asia/Shanghai');
  vi.setSystemTime(at - 60_000);
  native.getPending.mockResolvedValue({ notifications: [] });
});
afterEach(() => {
  setBusinessZone();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('requests Android wakeup alarms and upgrades a legacy future reminder once', async () => {
  native.getPending.mockResolvedValueOnce({ notifications: [legacy] });
  await sync();
  expect(native.schedule).toHaveBeenCalledWith({ notifications: [
    expect.objectContaining({ ...current, schedule: { at: new Date(at), allowWhileIdle: true } }),
  ] });
  native.getPending.mockResolvedValueOnce({ notifications: [current] });
  await sync();
  expect(native.schedule).toHaveBeenCalledTimes(1);
  expect(native.cancel).not.toHaveBeenCalled();
});

it('does not replace a live legacy alarm during the native handoff window', async () => {
  vi.setSystemTime(at - 2_000);
  native.getPending.mockResolvedValueOnce({ notifications: [legacy] });
  await sync();
  expect(native.schedule).not.toHaveBeenCalled();
  expect(native.cancel).not.toHaveBeenCalled();
});

it.each([0, 33_000, 121_000])('retains a matching native alarm %i ms after due, even across midnight', async delay => {
  vi.setSystemTime(at + delay);
  for (const notification of [legacy, current]) {
    native.getPending.mockResolvedValueOnce({ notifications: [notification] });
    await sync();
  }
  await sync(); // Already delivered, never replay on resume.
  expect(native.schedule).not.toHaveBeenCalled();
  expect(native.cancel).not.toHaveBeenCalled();
});

it('withdraws overdue reminders on completion, deletion, edit, and logout, excluding other accounts', async () => {
  vi.setSystemTime(at + 33_000);
  native.getPending.mockResolvedValue({ notifications: [
    current, { id: 100209, extra: { userId: 75, planId: 209 } },
  ] });
  await localScheduler.syncFromPlans([{ ...plan, done: true }], 74);
  await localScheduler.syncFromPlans([], 74);
  await localScheduler.syncFromPlans([{ ...plan, name: '其他任务' }], 74);
  await localScheduler.clearAll(74);
  expect(native.cancel).toHaveBeenCalledTimes(4);
  for (const [args] of native.cancel.mock.calls) expect(args.notifications).toEqual([{ id: 100207 }]);
  expect(native.schedule).not.toHaveBeenCalled();
});

it('does not schedule a newly expired plan after a slow native read', async () => {
  native.getPending.mockImplementationOnce(async () => {
    vi.setSystemTime(at + 1);
    return { notifications: [] };
  });
  await sync();
  expect(native.schedule).not.toHaveBeenCalled();
});

it('reschedules an overdue plan moved to the future without replacing another account', async () => {
  vi.setSystemTime(at + 33_000);
  native.getPending.mockResolvedValueOnce({ notifications: [current] });
  const updated = { ...plan, scheduledDate: '2026-12-21' };
  await localScheduler.syncFromPlans([updated], 74);
  expect(native.cancel).toHaveBeenCalledWith({ notifications: [{ id: current.id }] });
  expect(native.schedule).toHaveBeenCalledWith({ notifications: [expect.objectContaining({
    id: current.id, schedule: { at: new Date(at + 86_400_000), allowWhileIdle: true },
  })] });
  native.getPending.mockResolvedValueOnce({ notifications: [current] });
  await localScheduler.syncFromPlans([updated], 75);
  expect(native.cancel).toHaveBeenCalledTimes(1);
  expect(native.schedule).toHaveBeenCalledTimes(1);
});

it('expires abandoned Android entries after a day', async () => {
  vi.setSystemTime(at + 86_400_000);
  native.getPending.mockResolvedValueOnce({ notifications: [current] });
  await sync();
  expect(native.cancel).toHaveBeenCalledWith({ notifications: [{ id: current.id }] });
  expect(native.schedule).not.toHaveBeenCalled();
});

it('does not change iOS scheduling options', async () => {
  android.mockReturnValueOnce(false);
  await sync();
  expect(native.schedule.mock.calls[0][0].notifications[0].schedule).toEqual({ at: new Date(at) });
});

it('recovers a frozen Android alarm once when it stays pending in the foreground', async () => {
  vi.stubGlobal('document', { visibilityState: 'visible' });
  vi.setSystemTime(at + 33_000);
  native.getPending.mockResolvedValueOnce({ notifications: [current] })
    .mockResolvedValueOnce({ notifications: [current] });
  await sync();
  await vi.advanceTimersByTimeAsync(4_999);
  expect(native.cancel).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(native.cancel).toHaveBeenCalledWith({ notifications: [{ id: current.id }] });
  expect(native.schedule).toHaveBeenCalledWith({ notifications: [
    expect.objectContaining({ id: current.id, title: 'PlainList', body: plan.name, group: current.extra.group }),
  ] });
  expect(native.schedule.mock.calls[0][0].notifications[0]).not.toHaveProperty('schedule');
  await sync();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(native.schedule).toHaveBeenCalledTimes(1);
});

it.each(['delivered', 'gone', 'logout', 'hidden', 'foreign', 'revoked', 'edited', 'completed'])(
  'skips Android catch-up if the reminder becomes %s during the grace period', async state => {
    vi.stubGlobal('document', { visibilityState: 'visible' });
    vi.setSystemTime(at + 33_000);
    native.getPending.mockResolvedValueOnce({ notifications: [current] });
    await sync();
    if (state === 'delivered') native.getDeliveredNotifications.mockResolvedValueOnce({ notifications: [current] });
    if (state === 'hidden') vi.stubGlobal('document', { visibilityState: 'hidden' });
    if (state === 'logout') await localScheduler.clearAll(74);
    if (state === 'completed') await localScheduler.syncFromPlans([{ ...plan, done: true }], 74);
    if (state === 'revoked') native.checkPermissions.mockResolvedValueOnce({ display: 'denied' });
    const pending = { ...current, extra: { ...current.extra } };
    if (state === 'foreign') pending.extra.userId = 75;
    if (state === 'edited') pending.extra.at += 60_000;
    native.getPending.mockResolvedValue({ notifications: state === 'gone' ? [] : [pending] });
    await vi.advanceTimersByTimeAsync(6_000);
    expect(native.schedule).not.toHaveBeenCalled();
    expect(native.cancel).not.toHaveBeenCalled();
  });
