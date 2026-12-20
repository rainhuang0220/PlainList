import type { CheckDayState, ChecksByPlan } from '@plainlist/shared';
import { getMonthRange } from '@plainlist/shared';
import { defineStore } from 'pinia';
import { ref } from 'vue';
import { useApi } from '@/shared/api/useApi';
import { usePlansStore } from '@/features/plans/model/usePlansStore';

type Change = { done: boolean; actualMinutes?: number | null };
type CellQueue = {
  confirmed?: CheckDayState;
  next?: Change;
  running: Promise<void>;
};

export const useChecksStore = defineStore('checks', () => {
  const { get, put } = useApi();
  const checks = ref<ChecksByPlan>({});

  const plans = usePlansStore();
  let version = 0;
  let generation = 0;
  const queues = new Map<string, CellQueue>();
  const lastWrite = new Map<string, number>();
  // Remember completed ranges while earlier reads are pending, including
  // empty replies. An older response must not reintroduce an absent check.
  const pendingReads = new Set<number>();
  let completed: { from: string; to: string; version: number }[] = [];

  async function fetchRange(from: string, to: string) {
    if (from > to) return;
    const owner = generation;
    const started = ++version;
    pendingReads.add(started);
    try {
      const rows = await get<ChecksByPlan>(`/checks?from=${from}&to=${to}`);
      if (owner !== generation) return;
      for (const planId of new Set([...Object.keys(checks.value), ...Object.keys(rows)])) {
        const previous = checks.value[planId] ?? {};
        const incoming = rows[planId] ?? {};
        for (const day of new Set([...Object.keys(previous), ...Object.keys(incoming)])) {
          if (day < from || day > to) continue;
          const key = planId + '/' + day;
          if (queues.has(key) || (lastWrite.get(key) ?? 0) > started) continue;
          if (completed.some(range => range.version > started && range.from <= day && day <= range.to)) continue;
          if (incoming[day]) (checks.value[planId] ??= {})[day] = incoming[day];
          else delete previous[day];
        }
      }
      completed.push({ from, to, version: started });
    } finally {
      pendingReads.delete(started);
      const oldest = Math.min(...pendingReads);
      completed = completed.filter(range => range.version > oldest);
      for (const [key, revision] of lastWrite) if (revision < oldest) lastWrite.delete(key);
    }
  }

  async function fetchMonth(year: number, month: number) {
    const range = getMonthRange(year, month - 1);
    await fetchRange(range.from, range.to);
  }

  function isChecked(planId: number | string, dateKey: string) {
    return Boolean(checks.value[String(planId)]?.[dateKey]?.done);
  }

  function getActualMinutes(planId: number | string, dateKey: string): number | null {
    const value = checks.value[String(planId)]?.[dateKey]?.actualMinutes;
    return value ?? null;
  }

  function resolveOptimisticActual(
    planId: number,
    next: { done: boolean; actualMinutes?: number | null },
    previous: CheckDayState | undefined,
  ): number | null | undefined {
    if (!next.done) {
      return null;
    }
    if (next.actualMinutes != null) return next.actualMinutes;
    if (next.actualMinutes === undefined && previous?.actualMinutes != null) {
      return previous.actualMinutes;
    }
    const plan = plans.plans.find((item) => item.id === planId);
    return plan?.durationMinutes ?? null;
  }

  async function drain(key: string, queue: CellQueue, planId: number, date: string) {
    const cells = checks.value[planId];
    try {
      while (queue.next) {
        const next = queue.next;
        queue.next = undefined;
        try {
          const cell = await put<CheckDayState>('/checks', { planId, date, ...next });
          if (queues.get(key) !== queue) return;
          queue.confirmed = { done: cell.done, actualMinutes: cell.actualMinutes ?? null };
          if (!queue.next) cells[date] = queue.confirmed;
        } catch (error) {
          if (queues.get(key) !== queue) return;
          if (queue.next) continue;
          if (queue.confirmed) cells[date] = queue.confirmed;
          else delete cells[date];
          throw error;
        }
      }
    } finally {
      if (queues.get(key) === queue) {
        queues.delete(key);
        if (pendingReads.size) lastWrite.set(key, ++version);
      }
    }
  }

  function setCheck(planId: number, date: string, next: Change): Promise<void> {
    const key = planId + '/' + date;
    const previous = checks.value[planId]?.[date];
    checks.value[planId] ??= {};
    checks.value[planId][date] = {
      done: next.done,
      actualMinutes: resolveOptimisticActual(planId, next, previous),
    };
    const active = queues.get(key);
    if (active) {
      active.next = next;
      return active.running;
    }
    const queue: CellQueue = { confirmed: previous, next, running: Promise.resolve() };
    queues.set(key, queue);
    queue.running = drain(key, queue, planId, date);
    return queue.running;
  }

  async function toggle(planId: number, dateKey: string) {
    // Flip done; omit actualMinutes on become-done so API defaults / preserves custom.
    await setCheck(planId, dateKey, { done: !isChecked(planId, dateKey) });
  }

  function clear() {
    generation++;
    pendingReads.clear();
    completed = [];
    queues.clear();
    lastWrite.clear();
    checks.value = {};
  }

  return {
    checks,
    fetchRange,
    fetchMonth,
    isChecked,
    getActualMinutes,
    setCheck,
    toggle,
    clear,
  };
});
