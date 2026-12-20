import { LocalNotifications } from '@capacitor/local-notifications';
import { buildReminderSchedules } from './planReminders';
import type { NotificationScheduler, ReminderPlanLike } from './types';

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
  const desired = new Map(buildReminderSchedules(plans).map(item => [item.id, item]));
  const pending = await withTimeout(LocalNotifications.getPending(), 4000, 'getPending');
  const cancel: { id: number }[] = [];
  for (const { id, extra, body } of pending.notifications) {
    // Older PlainList notifications have a planId but no account. Retire
    // those once, without cancelling unrelated notifications on this device.
    if (!Number.isInteger(extra?.planId) || extra.planId + 100000 !== id
      || (extra.userId != null && extra.userId !== userId)) {
      desired.delete(id);
      continue;
    }
    const item = desired.get(id);
    if (item && extra.userId === userId && item.at.getTime() === extra.at && item.body === body) {
      desired.delete(id);
    } else cancel.push({ id });
  }
  if (revision != null && revision !== version) return;
  if (cancel.length) await LocalNotifications.cancel({ notifications: cancel });
  if (!desired.size || revision !== version) return;
  await LocalNotifications.schedule({
    notifications: [...desired.values()].map(({ id, title, body, at, planId }) => ({
      id, title, body, schedule: { at }, extra: { userId, planId, at: at.getTime() },
    })),
  });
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
  async requestPermission() {
    try {
      const current = await withTimeout(LocalNotifications.checkPermissions(), 4000, 'checkPermissions');
      if (current.display === 'granted') return true;
      const requested = await withTimeout(LocalNotifications.requestPermissions(), 15000, 'requestPermissions');
      return requested.display === 'granted';
    } catch (error) {
      console.warn('[notifications] permission failed', error);
      return false;
    }
  },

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
    await enqueue(() => reconcile(userId, []));
  },
};
