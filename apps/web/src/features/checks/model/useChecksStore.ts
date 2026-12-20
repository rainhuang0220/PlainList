import type { CheckDayState, ChecksByPlan } from '@plainlist/shared';
import { getMonthRange } from '@plainlist/shared';
import { defineStore } from 'pinia';
import { ref, shallowRef, watch } from 'vue';
import { useApi } from '@/shared/api/useApi';
import { useAuthStore } from '@/features/auth/model/useAuthStore';
import { usePlansStore } from '@/features/plans/model/usePlansStore';

type DayRead = {
  request: number;
  success: number;
  updatedAt: number | null;
  loading: boolean;
  failed: boolean;
};

export type CheckRangeStatus = {
  state: 'unread' | 'loading' | 'ready' | 'stale' | 'failed';
  updatedAt: number | null;
  hasData: boolean;
  writable: boolean;
};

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
  const auth = useAuthStore();
  let version = 0;
  let generation = 0;
  const queues = new Map<string, CellQueue>();
  const lastWrite = new Map<string, number>();
  const pendingReads = new Set<number>();
  // Overlapping week, month and year reads share coverage, including empty
  // replies. Store only boundaries: reminder lookahead can span many years.
  // ISO date-only strings parse as UTC, so day arithmetic never crosses DST.
  type Boundary = { time: number; read: DayRead | undefined };
  const reads = shallowRef<Boundary[]>([]);

  function readAt(time: number) {
    const list = reads.value;
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i].time <= time) return list[i].read;
    }
  }

  function updateRange(from: string, to: string, apply: (read?: DayRead) => DayRead | undefined) {
    const start = Date.parse(from);
    const end = Date.parse(to) + 86_400_000;
    const times = new Set(reads.value.map(boundary => boundary.time));
    times.add(start);
    times.add(end);
    let previous: DayRead | undefined;
    let index = 0;
    const next: Boundary[] = [];
    for (const time of [...times].sort((a, b) => a - b)) {
      if (reads.value[index]?.time === time) previous = reads.value[index++].read;
      const read = time >= start && time < end ? apply(previous) : previous;
      if (next[next.length - 1]?.read !== read) next.push({ time, read });
    }
    reads.value = next;
  }

  function canWrite(day: string) {
    const read = readAt(Date.parse(day));
    return read?.updatedAt != null && !read.failed;
  }

  function rangeStatus(from: string, to: string): CheckRangeStatus {
    const start = Date.parse(from);
    const end = Date.parse(to);
    const covered = reads.value.filter(({ time }) => time > start && time <= end).map(({ read }) => read);
    if (start <= end) covered.unshift(readAt(start));
    const loading = covered.some(read => read?.loading);
    const failed = covered.some(read => read?.failed);
    const hasData = covered.every(read => read?.updatedAt != null);
    const updatedAt = hasData && covered.length ? Math.min(...covered.map(read => read!.updatedAt!)) : null;
    return {
      state: loading ? 'loading' : failed ? (hasData ? 'stale' : 'failed') : hasData ? 'ready' : 'unread',
      updatedAt: hasData ? updatedAt : null,
      hasData,
      writable: hasData && !failed,
    };
  }

  async function fetchRange(from: string, to: string) {
    if (from > to) return;
    const owner = generation;
    const started = ++version;
    updateRange(from, to, old => ({
      request: started, success: old?.success ?? 0, updatedAt: old?.updatedAt ?? null,
      loading: true, failed: old?.failed ?? false,
    }));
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
          if ((readAt(Date.parse(day))?.success ?? 0) > started) continue;
          if (incoming[day]) (checks.value[planId] ??= {})[day] = incoming[day];
          else delete previous[day];
        }
      }
      const fresh: DayRead = {
        request: started, success: started, updatedAt: Date.now(), loading: false, failed: false,
      };
      updateRange(from, to, read => {
        if (!read || read.success > started) return read;
        if (read.request === started) return fresh;
        // Older data can supply a missing baseline but cannot dismiss a
        // newer failed or pending refresh.
        return { ...read, success: started, updatedAt: fresh.updatedAt };
      });
    } catch (error) {
      if (owner !== generation) return;
      updateRange(from, to, read => read?.request === started
        ? { ...read, loading: false, failed: true } : read);
      throw error;
    } finally {
      pendingReads.delete(started);
      const oldest = Math.min(...pendingReads);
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
    if (!canWrite(date)) return Promise.reject(new Error('请先重新读取当天的打卡记录。'));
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
    reads.value = [];
    queues.clear();
    lastWrite.clear();
    checks.value = {};
  }

  watch(() => auth.sessionVersion, clear, { flush: 'sync' });

  return {
    checks,
    rangeStatus,
    canWrite,
    fetchRange,
    fetchMonth,
    isChecked,
    getActualMinutes,
    setCheck,
    toggle,
    clear,
  };
});
