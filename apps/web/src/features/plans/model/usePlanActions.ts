import type { PlanRecord, TrashedPlan } from '@plainlist/shared';
import { computed, ref, watch, type Ref } from 'vue';
import { usePlansStore } from './usePlansStore';
import { useChecksStore } from '@/features/checks/model/useChecksStore';
import { useAuthStore } from '@/features/auth/model/useAuthStore';

export function usePlanActions(today: Ref<string>) {
  const plans = usePlansStore();
  const checks = useChecksStore();
  const auth = useAuthStore();
  const detailId = ref<number | null>(null);
  const checkErrors = ref<Record<number, string>>({});
  const checkAttempts = new Map<number, {done: boolean}>();
  const stopped = computed(() => plans.plans.filter(plan => plan.stoppedFrom));
  const trash = ref<TrashedPlan[]>([]);
  const archiveOpen = ref(false);
  const archiveError = ref('');
  const fetching = ref(false);
  const busy = ref(false);
  const actionError = ref('');
  let archiveRead = 0;

  watch(today, () => {
    detailId.value = null;
    checkErrors.value = {};
    checkAttempts.clear();
    if (archiveOpen.value) void loadArchive();
  });

  function toggleDetails(id: number) {
    detailId.value = detailId.value === id ? null : id;
  }

  async function toggleCheck(plan: PlanRecord, retry = false) {
    const day = today.value;
    // A failed check followed by a failed undo may already look unchecked.
    // Retry the requested state explicitly, never flip the rollback result.
    const previous = retry ? checkAttempts.get(plan.id) : undefined;
    const attempt = { done: previous?.done ?? !checks.isChecked(plan.id, day) };
    checkAttempts.set(plan.id, attempt);
    delete checkErrors.value[plan.id];
    try {
      await checks.setCheck(plan.id, day, attempt);
      if (checkAttempts.get(plan.id) === attempt) checkAttempts.delete(plan.id);
    } catch {
      if (day === today.value && checkAttempts.get(plan.id) === attempt) {
        checkErrors.value[plan.id] = '打卡未同步，已恢复上次状态。请重试。';
      }
    }
  }

  async function loadArchive() {
    const request = ++archiveRead;
    fetching.value = true;
    archiveError.value = '';
    try {
      const result = await plans.trash();
      if (request === archiveRead) trash.value = result;
    } catch {
      if (request === archiveRead) archiveError.value = '回收站读取失败，请重试。';
    } finally {
      if (request === archiveRead) fetching.value = false;
    }
  }

  function toggleArchive(event: Event) {
    archiveOpen.value = (event.target as HTMLDetailsElement).open;
    if (archiveOpen.value) void loadArchive();
  }

  async function changePlan(action: () => Promise<void>) {
    if (busy.value) return;
    busy.value = true;
    actionError.value = '';
    try {
      await action();
    } catch (error) {
      actionError.value = error instanceof Error ? error.message : '操作未完成，请重试。';
    } finally {
      busy.value = false;
    }
  }

  function stopHabit(plan: PlanRecord) {
    return changePlan(async () => {
      if (!window.confirm('从今天起停止「' + plan.name + '」？此前的记录仍可查看。今天起不再计入统计，可在下方撤销停止。')) return;
      await plans.stop(plan.id, today.value);
      detailId.value = null;
    });
  }

  function moveToTrash(plan: PlanRecord) {
    return changePlan(async () => {
      const current = await plans.impact(plan.id);
      if (auth.sessionSignal?.aborted) return;
      if (current.checkedDays == null) throw new Error('未能确认受影响的天数，请刷新后重试。');
      const message = '将「' + current.name + '」移入回收站？将从历史统计中移除 ' +
        current.checkedDays + ' 个打卡日。30 天内可恢复，逾期将无法恢复。';
      if (!window.confirm(message)) return;
      await plans.remove(plan.id, current.checkedDays);
      detailId.value = null;
      if (archiveOpen.value) await loadArchive();
    });
  }

  const missingHistory = ref<{from: string, to: string} | null>(null);
  async function reloadHistory() {
    const range = missingHistory.value;
    if (!range) return;
    try {
      await checks.fetchRange(range.from, range.to);
      if (range === missingHistory.value) missingHistory.value = null;
    } catch {
      // Keep the retry visible. The plan was restored and must not be restored twice.
    }
  }

  function restore(plan: PlanRecord, source: 'stopped' | 'trash') {
    return changePlan(async () => {
      if (source === 'stopped' && !window.confirm('撤销停止后，自 ' + plan.stoppedFrom + ' 起的每一天都会重新计入统计。继续吗？')) return;
      await plans.restore(plan.id, source);
      if (source === 'trash') {
        trash.value = trash.value.filter(row => row.id !== plan.id);
        if (fetching.value) await loadArchive();
      }
      const from = plan.scheduledDate ?? plan.visibleFrom ?? today.value;
      const to = plan.scheduledDate ?? today.value;
      const pending = missingHistory.value;
      missingHistory.value = {
        from: pending && pending.from < from ? pending.from : from,
        to: pending && pending.to > to ? pending.to : to,
      };
      await reloadHistory();
    });
  }

  return {
    detailId, checkErrors, toggleCheck, toggleDetails,
    stopped, trash, archiveError, fetching, loadArchive, toggleArchive, busy,
    actionError, stopHabit, moveToTrash, restore, missingHistory, reloadHistory,
  };
}
