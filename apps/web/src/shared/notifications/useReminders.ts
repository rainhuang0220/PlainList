import { businessNow } from '@/shared/clock/businessTime';
import { Preferences } from '@capacitor/preferences';
import { defineStore } from 'pinia';
import { onScopeDispose, ref, watch } from 'vue';
import { useChecksStore } from '@/features/checks/model/useChecksStore';
import { usePlansStore } from '@/features/plans/model/usePlansStore';
import { isNativePlatform } from '@/shared/platform';
import { getNotificationScheduler, type PermissionResult } from './index';

export const useReminders = defineStore('reminders', () => {
  const plans = usePlansStore();
  const checks = useChecksStore();
  const scheduler = getNotificationScheduler();
  const enabled = ref(false);
  const waiting = ref(false);
  const busy = ref(false);
  const message = ref('');
  const owner = ref<number>();
  const key = (userId: number) => 'plainlist.reminders.' + userId;
  const lastOwner = 'plainlist.reminders.lastOwner';
  const syncPaused = ref(false);
  let version = 0;
  async function refresh() {
    const revision = version;
    const userId = owner.value;
    if (!waiting.value || !userId) return;
    // focus may arrive before the user has answered the system dialog.
    if (await scheduler.checkPermission() === 'granted') {
      await finishPermission(userId, revision, 'granted');
    }
  }
  if (isNativePlatform() && typeof window !== 'undefined') {
    window.addEventListener('focus', refresh);
    window.addEventListener('plainlist:resume', refresh);
    onScopeDispose(() => {
      version++;
      window.removeEventListener('focus', refresh);
      window.removeEventListener('plainlist:resume', refresh);
    });
  }

  async function clearPrevious(keep?: number) {
    const previous = Number((await Preferences.get({ key: lastOwner })).value);
    if (!Number.isSafeInteger(previous) || previous <= 0 || previous === keep) return;
    await scheduler.clearAll(previous);
    await Preferences.remove({ key: lastOwner });
  }

  // Dashboard reads normally stop at month end. Load future completions
  // before creating any alerts, including those set on another device.
  async function loadFutureChecks() {
    const now = businessNow();
    const next = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    const dates = plans.plans.flatMap(p => p.type === 'todo' && p.scheduledDate
      && new Date(p.scheduledDate + 'T00:00:00') >= next ? [p.scheduledDate] : []).sort();
    if (dates.length) await checks.fetchRange(dates[0], dates[dates.length - 1]);
  }

  async function afterRefresh(userId: number | null) {
    if (!isNativePlatform()) return;
    if (!userId || userId !== owner.value) return;
    if (enabled.value) await loadFutureChecks();
    if (owner.value === userId) syncPaused.value = false;
  }

  async function start(userId: number, revision: number) {
    await loadFutureChecks();
    if (revision !== version) return;
    await Preferences.set({ key: lastOwner, value: String(userId) });
    if (revision !== version) return;
    await Preferences.set({ key: key(userId), value: 'on' });
    if (revision === version) enabled.value = true;
  }

  watch(() => {
    if (!enabled.value || syncPaused.value) return;
    return plans.plans.filter(p => p.type === 'todo' && p.scheduledDate)
      .map(({ id, name, type, scheduledDate, time }) => ({
        id, name, type, scheduledDate, time, done: checks.isChecked(id, scheduledDate!),
      }));
  }, async items => {
    const revision = version;
    if (!items || !owner.value) return;
    try {
      await scheduler.syncFromPlans(items, owner.value);
      if (version === revision) message.value = '';
    } catch {
      if (version === revision) message.value = '同步提醒失败，请检查系统通知权限后重新开启。';
    }
  });

  async function restore(userId: number | null) {
    if (!isNativePlatform() || !userId) return;
    const revision = ++version;
    waiting.value = false;
    enabled.value = false;
    message.value = '';
    owner.value = userId;
    busy.value = true;
    try {
      await clearPrevious(userId);
      const { value } = await Preferences.get({ key: key(userId) });
      if (revision !== version) return;
      if (value === 'on') await start(userId, revision);
      else await scheduler.clearAll(userId);
    } catch {
      if (revision === version) message.value = '恢复提醒失败，请检查连接并重试。';
    } finally {
      if (revision === version) busy.value = false;
    }
  }

  async function finishPermission(userId: number, revision: number, result: PermissionResult) {
    if (owner.value !== userId || revision !== version || !waiting.value) return;
    if (result === 'timeout') {
      message.value = '等待通知授权超时，仍可在系统中允许，返回后将重新检查。';
      return;
    }
    waiting.value = false;
    if (result !== 'granted') {
      message.value = result === 'denied' ? '通知权限已拒绝，可在系统设置中允许后重试。'
        : result === 'prompt' ? '已取消通知授权。' : '读取通知权限失败，请重试。';
      return;
    }
    // A foreground check and the native callback can both observe the grant.
    // Claim this request once before the asynchronous startup work.
    const startup = ++version;
    busy.value = true;
    message.value = '';
    try {
      await start(userId, startup);
    } catch {
      if (startup === version) message.value = '开启提醒失败，请检查设备和网络后重试。';
    } finally {
      if (startup === version) busy.value = false;
    }
  }

  async function toggle() {
    const userId = owner.value;
    if (waiting.value) {
      version++;
      waiting.value = false;
      busy.value = false;
      message.value = '';
      return;
    }
    if (!userId || busy.value) return;
    const revision = ++version;
    busy.value = true;
    message.value = '';
    try {
      if (enabled.value) {
        await Preferences.remove({ key: key(userId) });
        enabled.value = false;
        await scheduler.clearAll(userId);
        await Preferences.remove({ key: lastOwner });
      } else {
        await clearPrevious(userId);
        if (revision !== version) return;
        waiting.value = true;
        message.value = '正在等待系统通知授权…';
        const current = await scheduler.checkPermission();
        if (revision !== version) return;
        if (current === 'denied') {
          message.value = '请在系统设置中允许通知，返回后将自动开启提醒。';
          return;
        }
        const finish = (result: PermissionResult) => finishPermission(userId, revision, result);
        await finish(current === 'prompt' ? await scheduler.requestPermission(finish) : current);
      }
    } catch {
      if (revision === version) {
        waiting.value = false;
        message.value = '更改提醒失败，请检查设备和网络后重试。';
      }
    } finally {
      if (revision === version) busy.value = false;
    }
  }

  async function detach(userId: number | null) {
    version++;
    owner.value = undefined;
    enabled.value = false;
    waiting.value = false;
    message.value = '';
    busy.value = false;
    if (!isNativePlatform()) return;
    if (userId) await scheduler.clearAll(userId);
    await clearPrevious(userId ?? undefined);
    await Preferences.remove({ key: lastOwner });
  }

  return { syncPaused, afterRefresh, enabled, busy, waiting, owner, message, restore, toggle, detach };
});
