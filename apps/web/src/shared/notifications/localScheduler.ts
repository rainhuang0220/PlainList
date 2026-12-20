import { LocalNotifications } from '@capacitor/local-notifications';
import { isAndroid } from '../platform';
import { buildReminderSchedules } from './planReminders';
import type { NotificationScheduler, PermissionResult, ReminderPlanLike } from './types';

// Keep a matching Android alarm through a delayed dispatch, including midnight.
// Never recreate an expired alarm. Drop abandoned native entries after a day.
const ANDROID_PENDING_GRACE_MS = 24 * 60 * 60 * 1000;
// Native replacement cancels the old alarm before rejecting a past timestamp.
const ANDROID_REPLACEMENT_MARGIN_MS = 5_000;
const reminderGroup = (userId: number) => 'plainlist.reminders.' + userId;

// The native dialog can outlive a JS timeout. Keep its result available to
// the requesting session without blocking the notification mutation queue.
function readPermission(
  method: 'checkPermissions' | 'requestPermissions',
  ms: number,
  onLateResult?: (result: PermissionResult) => void,
): Promise<PermissionResult> {
  return new Promise(resolve => {
    let timedOut = false;
    const timer = window.setTimeout(() => {
      timedOut = true;
      resolve('timeout');
    }, ms);
    function finish(result: PermissionResult) {
      window.clearTimeout(timer);
      if (timedOut) onLateResult?.(result);
      else resolve(result);
    }
    Promise.resolve().then(() => LocalNotifications[method]()).then(
      ({ display }) => finish(display === 'prompt-with-rationale' ? 'prompt' : display),
      () => finish('error'),
    );
  });
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    promise.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        window.clearTimeout(timer);
        reject(error);
      },
    );
  });
}

async function reconcile(userId: number, plans: ReminderPlanLike[], revision?: number) {
  const android = isAndroid();
  const cutoff = new Date(Date.now() - (android ? ANDROID_PENDING_GRACE_MS : 0));
  const desired = new Map(buildReminderSchedules(plans, cutoff).map(item => [item.id, item]));
  const pending = await withTimeout(LocalNotifications.getPending(), 4000, 'getPending');
  const cancel: { id: number }[] = [];
  const upgrades = new Set<number>();
  for (const { id, extra, body } of pending.notifications) {
    // Older PlainList notifications have a planId but no account. Retire
    // those once, without cancelling unrelated notifications on this device.
    if (!Number.isInteger(extra?.planId) || extra.planId + 100000 !== id
      || (extra.userId != null && extra.userId !== userId)) {
      desired.delete(id);
      continue;
    }
    const item = desired.get(id);
    if (item && extra.userId === userId && extra.group === reminderGroup(userId)
      && item.at.getTime() === extra.at && item.body === body) {
      // The plugin replaces a future non-wakeup alarm by ID. Once due,
      // cancelling it can also remove the just-posted notification.
      if (!android || extra.allowWhileIdle === true) desired.delete(id);
      else upgrades.add(id);
    } else cancel.push({ id });
  }
  if (revision != null && revision !== version) return;
  if (cancel.length) await LocalNotifications.cancel({ notifications: cancel });
  if (!desired.size || revision !== version) return;
  const group = reminderGroup(userId);
  const now = Date.now();
  const future = [...desired.values()].filter(({ id, at }) =>
    at.getTime() > now + (upgrades.has(id) ? ANDROID_REPLACEMENT_MARGIN_MS : 0));
  if (!future.length) return;
  // Android getPending() omits schedule.allowWhileIdle, but preserves extra.
  const wakeup = android ? { allowWhileIdle: true } : {};
  await LocalNotifications.schedule({
    notifications: future.map(({ id, title, body, at, planId }) => ({
      id, title, body, group, schedule: { at, ...wakeup },
      extra: { userId, planId, group, at: at.getTime(), ...wakeup },
    })),
  });
}

async function clearDelivered(userId: number) {
  const delivered = await withTimeout(LocalNotifications.getDeliveredNotifications(), 4000, 'getDeliveredNotifications');
  const notifications = delivered.notifications.filter(({ id, extra, group }) => {
    // Android exposes the notification group, not Capacitor's custom extra.
    // iOS preserves extra. Leave unidentifiable legacy notifications alone.
    if (group != null) return group === reminderGroup(userId);
    return extra?.userId === userId && Number.isInteger(extra.planId) && extra.planId + 100000 === id;
  });
  if (notifications.length) await LocalNotifications.removeDeliveredNotifications({ notifications });
}

// Permission prompts may resolve after logout. Never let an earlier prompt
// enqueue work after clearAll, and serialize changes already sent to native.
let version = 0;
let changes = Promise.resolve();
function enqueue(action: () => Promise<void>) {
  changes = changes.catch(() => {}).then(action);
  // Time out the caller, never the queue. A native mutation cannot be
  // cancelled, so the logout barrier must also wait for a late completion.
  return withTimeout(changes, 8000, 'notification update');
}

export const localScheduler: NotificationScheduler = {
  checkPermission: () => readPermission('checkPermissions', 4000),
  requestPermission: onLateResult => readPermission('requestPermissions', 15000, onLateResult),

  async syncFromPlans(plans: ReminderPlanLike[], userId: number) {
    const revision = ++version;
    const permission = await withTimeout(LocalNotifications.checkPermissions(), 4000, 'checkPermissions');
    if (revision !== version) return;
    if (permission.display !== 'granted') throw new Error('请在系统设置中允许通知');
    await enqueue(async () => {
      if (revision === version) await reconcile(userId, plans, revision);
    });
  },

  async clearAll(userId: number) {
    version++;
    await enqueue(async () => {
      try {
        await reconcile(userId, []);
      } finally {
        await clearDelivered(userId);
      }
    });
  },
};
