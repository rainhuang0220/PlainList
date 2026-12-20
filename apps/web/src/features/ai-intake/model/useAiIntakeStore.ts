import { businessNow } from '@/shared/clock/businessTime';
import type { AiIntakeDiscarded, AiIntakeItem, AiIntakeResponse, PlanBatch, PlanSnapshot } from '@plainlist/shared';
import {
  isPlanVisibleOnDate, planBatchPreviewSchema, resolveIntakeDuration, scheduleSlot, shiftDateKey,
  slotsOverlap, toDateKey,
} from '@plainlist/shared';
import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { useAuthStore } from '@/features/auth/model/useAuthStore';
import { useChecksStore } from '@/features/checks/model/useChecksStore';
import { usePlansStore } from '@/features/plans/model/usePlansStore';
import { useApi } from '@/shared/api/useApi';

export interface DraftItem extends AiIntakeItem {
  draftId: string;
}

type BatchPreview = Omit<PlanBatch, 'operationId'>;

function toPlanItem(draft: DraftItem): PlanBatch['items'][number] {
  const time = draft.time.trim().replace(/^(\d{1,2}):(\d{1,2})$/, (_, h, m) =>
    h.padStart(2, '0') + ':' + m.padStart(2, '0'));
  const item = { name: draft.name.trim(), type: draft.type, time };
  return draft.durationMinutes == null ? item : { ...item, durationMinutes: draft.durationMinutes };
}

export const useAiIntakeStore = defineStore('aiIntake', () => {
  const { post } = useApi();
  const auth = useAuthStore();
  const plans = usePlansStore();
  const checks = useChecksStore();
  let generation = 0;
  let parsing: AbortController | undefined;
  const context = ref<{ day: string; userId: number; session: number; text: string } | null>(null);
  const lastResponse = ref<AiIntakeResponse | null>(null);
  const drafts = ref<DraftItem[]>([]);
  const loading = ref(false);
  const committing = ref(false);
  const error = ref('');
  const selection = ref<PlanSnapshot[] | null>(null);
  const clearTodos = computed(() => selection.value !== null);
  const discarded = computed<AiIntakeDiscarded[]>(() => lastResponse.value?.discarded ?? []);
  const sourceText = computed(() => context.value?.text ?? '');
  const clearDirective = computed(() => lastResponse.value?.directives ?? null);
  const clearOnly = computed(() =>
    lastResponse.value?.items.length === 0 && !discarded.value.length
    && context.value?.text.replace(/[，,。;；！!\s]+$/, '') === clearDirective.value?.matchedText,
  );

  const completedCount = computed(() => {
    const day = context.value?.day;
    if (!day) return 0;
    return plans.plans.filter(plan => plan.type === 'todo' && plan.scheduledDate === day
      && checks.isChecked(plan.id, day)).length;
  });

  const currentTodos = computed<PlanSnapshot[]>(() => {
    const day = context.value?.day;
    if (!day) return [];
    return plans.plans
      .filter(plan => plan.type === 'todo' && plan.scheduledDate === day
        && !checks.isChecked(plan.id, day) && checks.getActualMinutes(plan.id, day) == null)
      .map(plan => ({
        id: plan.id, name: plan.name, time: plan.time,
        description: plan.description ?? null, durationMinutes: plan.durationMinutes ?? null,
      }));
  });

  async function parse(text: string, referenceDate = toDateKey(businessNow())) {
    if (committing.value) return;
    reset();
    const request = generation;
    const controller = new AbortController();
    parsing = controller;
    const { userId, sessionVersion } = auth;
    loading.value = true;
    try {
      const response = await post<AiIntakeResponse>('/ai-intake', { text, referenceDate }, controller.signal);
      if (request !== generation || userId !== auth.userId || sessionVersion !== auth.sessionVersion) return;
      context.value = { day: referenceDate, userId, session: sessionVersion, text: text.trim() };
      lastResponse.value = response;
      drafts.value = response.items.map((item, i) => ({ ...item, durationMinutes: resolveIntakeDuration(item), draftId: 'intake-' + request + '-' + i }));
      return response;
    } catch (caughtError) {
      if (request !== generation) return;
      error.value = caughtError instanceof Error ? caughtError.message : 'Failed to parse intake';
      throw caughtError;
    } finally {
      if (request === generation) {
        loading.value = false;
        parsing = undefined;
      }
    }
  }

  function updateDraft(draftId: string, patch: Partial<AiIntakeItem>) {
    if (committing.value) return;
    drafts.value = drafts.value.map((draft) => (draft.draftId === draftId ? { ...draft, ...patch } : draft));
  }

  function removeDraft(draftId: string) {
    if (committing.value) return;
    drafts.value = drafts.value.filter((draft) => draft.draftId !== draftId);
    if (!drafts.value.length) selection.value = null;
  }

  function setClearTodos(value: boolean) {
    if (committing.value) return;
    selection.value = value && clearDirective.value?.clearTodayTodos && currentTodos.value.length
      ? currentTodos.value : null;
  }

  function assertCurrent() {
    const source = context.value;
    if (!source?.userId || auth.userId !== source.userId || auth.sessionVersion !== source.session
      || source.day !== toDateKey(businessNow())) {
      throw new Error('日期或登录账号已变化，请重新整理清单。');
    }
    if (selection.value && JSON.stringify(selection.value) !== JSON.stringify(currentTodos.value)) {
      selection.value = null;
      throw new Error('待删除的任务已变化，请核对后重新勾选。');
    }
    return source;
  }

  const keepDuplicateHabits = ref(false);
  const normalized = computed(() => drafts.value.map(toPlanItem));
  const withoutDuplicates = computed(() => {
    const keyFor = (p: { name: string; time: string; durationMinutes?: number | null; description?: string | null }) =>
      JSON.stringify([p.name.trim(), p.time, p.durationMinutes ?? null, p.description ?? '']);
    const seen = new Set(plans.plans.filter(p => p.type === 'habit' && !p.stoppedFrom).map(keyFor));
    return normalized.value.filter(item => {
      if (item.type !== 'habit') return true;
      const key = keyFor(item);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  });
  const occupied = computed(() => {
    const day = context.value?.day;
    if (!day) return [];
    const removed = new Set(selection.value?.map(plan => plan.id));
    const previous = shiftDateKey(day, -1);
    const dates = [day, previous, shiftDateKey(day, 1)];
    return plans.plans.flatMap(plan => {
      if (removed.has(plan.id) || (plan.type === 'todo' && !dates.includes(plan.scheduledDate ?? ''))) return [];
      return dates.flatMap(date => {
        if (!isPlanVisibleOnDate(plan, date) || (date === previous && !plan.durationMinutes)) return [];
        const slot = scheduleSlot(date, plan.time, plan.durationMinutes ?? null);
        return slot && (date !== previous || slot.crossesMidnight) ? [{ slot, name: plan.name }] : [];
      });
    });
  });
  const previewRows = computed(() => {
    const day = context.value?.day;
    if (!day) return [];
    const included = keepDuplicateHabits.value ? null : new Set(withoutDuplicates.value);
    const rows = normalized.value.map((item, index) => ({
      id: drafts.value[index].draftId,
      name: item.name,
      skipped: included !== null && !included.has(item),
      slot: scheduleSlot(day, item.time, item.durationMinutes ?? null),
    }));
    return rows.map(row => {
      const { slot } = row;
      if (!slot || row.skipped) return { ...row, conflict: undefined };
      const overlap = rows.find(other => other !== row && !other.skipped && other.slot && slotsOverlap(other.slot, slot))
        ?? occupied.value.find(other => slotsOverlap(other.slot, slot));
      return { ...row, conflict: overlap?.name };
    });
  });
  const duplicateHabitCount = computed(() => drafts.value.length - withoutDuplicates.value.length);

  function preview(): BatchPreview {
    const { day, userId } = assertCurrent();
    const items = normalized.value;
    const mode = !selection.value ? 'append' : clearOnly.value ? 'clear' : 'replace';
    const batch: BatchPreview = { day, userId, mode, items, expected: selection.value ?? [] };
    // Validate every draft before skipping any existing habits or asking for confirmation.
    if (!planBatchPreviewSchema.safeParse(batch).success) {
      throw new Error('请检查所有条目的名称和时间（例如 09:00）。替换清单至少需要一条新计划。');
    }
    if (!keepDuplicateHabits.value) batch.items = withoutDuplicates.value;
    if (items.length && !batch.items.length) throw new Error('这些习惯已存在，没有新条目可加入。');
    return batch;
  }

  async function commit(confirm: (batch: BatchPreview) => boolean): Promise<boolean> {
    if (committing.value || loading.value) return false;
    error.value = '';
    const request = generation;
    committing.value = true;
    try {
      const batch = preview();
      if (batch.mode !== 'append' && !confirm(batch)) return false;
      assertCurrent();
      await plans.commitBatch(batch);
      if (request !== generation) return false;
      reset();
      return true;
    } catch (cause) {
      if (request !== generation) return false;
      error.value = cause instanceof Error ? cause.message : '提交失败，草稿已保留。';
      throw cause;
    } finally {
      committing.value = false;
    }
  }

  function cancelParse() {
    if (!parsing) return;
    reset();
    error.value = '已取消整理，原文已保留。';
  }

  function reset() {
    generation++;
    parsing?.abort();
    parsing = undefined;
    keepDuplicateHabits.value = false;
    context.value = null;
    lastResponse.value = null;
    drafts.value = [];
    error.value = '';
    loading.value = false;
    selection.value = null;
  }

  return {
    lastResponse, drafts, discarded, sourceText, clearDirective, clearOnly, clearTodos, currentTodos,
    keepDuplicateHabits, duplicateHabitCount, completedCount, previewRows,
    loading, committing, error, parse, cancelParse, commit, updateDraft, removeDraft, setClearTodos, reset,
  };
});
