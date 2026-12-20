import { Preferences } from '@capacitor/preferences';
import { defineStore } from 'pinia';
import { onScopeDispose, ref, watch } from 'vue';
import { useChecksStore } from '@/features/checks/model/useChecksStore';
import { usePlansStore } from '@/features/plans/model/usePlansStore';
import { isNativePlatform } from '@/shared/platform';
import { getNotificationScheduler } from './index';

export const useReminders = defineStore('reminders', () => {
  const plans = usePlansStore();
  const checks = useChecksStore();
  const scheduler = getNotificationScheduler();
  const enabled = ref(false);
  const busy = ref(false);
  const message = ref('');
  const owner = ref<number>();
  const key = (userId: number) => 'plainlist.reminders.' + userId;
  const lastOwner = 'plainlist.reminders.lastOwner';
  const foreground = ref(0);
  const refresh = () => { if (enabled.value) foreground.value++; };
  if (isNativePlatform() && typeof window !== 'undefined') {
    window.addEventListener('focus', refresh);
    window.addEventListener('plainlist:resume', refresh);
    onScopeDispose(() => {
      window.removeEventListener('focus', refresh);
      window.removeEventListener('plainlist:resume', refresh);
    });
  }
  let version = 0;

  async function clearPrevious(keep?: number) {
    const previous = Number((await Preferences.get({ key: lastOwner })).value);
    if (!Number.isSafeInteger(previous) || previous <= 0 || previous === keep) return;
    await scheduler.clearAll(previous);
    await Preferences.remove({ key: lastOwner });
  }

  // Dashboard reads normally stop at month end. Load future completions
  // before creating any alerts, including those set on another device.
  async function start(userId: number, revision: number) {
    const now = new Date();
    const next = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    const dates = plans.plans.flatMap(p => p.type === 'todo' && p.scheduledDate
      && new Date(p.scheduledDate + 'T00:00:00') >= next ? [p.scheduledDate] : []).sort();
    if (dates.length) await checks.fetchRange(dates[0], dates[dates.length - 1]);
    if (revision !== version) return;
    await Preferences.set({ key: lastOwner, value: String(userId) });
    if (revision !== version) return;
    await Preferences.set({ key: key(userId), value: 'on' });
    if (revision === version) enabled.value = true;
  }

  watch(() => {
    if (!enabled.value) return;
    void foreground.value;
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

  async function toggle() {
    const userId = owner.value;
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
        const allowed = await scheduler.requestPermission();
        if (revision !== version) return;
        if (!allowed) {
          message.value = '未获通知权限，可在系统设置中允许后重试。';
          return;
        }
        await start(userId, revision);
      }
    } catch {
      if (revision === version) message.value = '更改提醒失败，请检查设备和网络后重试。';
    } finally {
      if (revision === version) busy.value = false;
    }
  }

  async function detach(userId: number | null) {
    version++;
    owner.value = undefined;
    enabled.value = false;
    if (!isNativePlatform()) return;
    if (userId) await scheduler.clearAll(userId);
    await clearPrevious(userId ?? undefined);
    await Preferences.remove({ key: lastOwner });
  }

  return { enabled, busy, owner, message, restore, toggle, detach };
});
