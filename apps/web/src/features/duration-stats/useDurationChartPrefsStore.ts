import type { DurationChartPrefs, DurationChartMerge } from '@plainlist/shared';
import { defineStore } from 'pinia';
import { ref } from 'vue';
import { useApi } from '@/shared/api/useApi';
import type { DurationChartScope } from './scopeKeys';

// Older API responses do not carry a version. When present it travels with the snapshot.
type Snapshot = DurationChartPrefs & { version?: number };
type Edit = (current: Snapshot) => Snapshot;

function prefsCacheKey(scope: DurationChartScope, scopeKey: string): string {
  return `${scope}:${scopeKey}`;
}

function sameMerge(a: DurationChartMerge, b: DurationChartMerge) {
  return a.label === b.label && a.planIds.length === b.planIds.length
    && a.planIds.every((id, index) => id === b.planIds[index]);
}

export const useDurationChartPrefsStore = defineStore('durationChartPrefs', () => {
  const { get, put } = useApi();
  const byKey = ref<Record<string, Snapshot>>({});
  const tails = new Map<string, Promise<Snapshot>>();
  let session = 0;

  function getPrefs(scope: DurationChartScope, scopeKey: string): Snapshot {
    return byKey.value[prefsCacheKey(scope, scopeKey)] ?? { hiddenPlanIds: [], merges: [] };
  }

  function isLoaded(scope: DurationChartScope, scopeKey: string): boolean {
    return Boolean(byKey.value[prefsCacheKey(scope, scopeKey)]);
  }

  // Read and derive the next snapshot inside the same queue, including the first load.
  function enqueue(scope: DurationChartScope, scopeKey: string, edit?: Edit, reload = false) {
    const key = prefsCacheKey(scope, scopeKey);
    const url = `/duration-chart-prefs?scope=${encodeURIComponent(scope)}&scopeKey=${encodeURIComponent(scopeKey)}`;
    const owner = session;
    function assertCurrent() {
      if (owner !== session) throw new Error('Session changed');
    }
    async function read() {
      const value = await get<Snapshot>(url);
      assertCurrent();
      byKey.value[key] = value;
      return value;
    }
    async function run() {
      assertCurrent();
      const current = reload || !byKey.value[key] ? await read() : byKey.value[key];
      assertCurrent();
      if (!edit) return current;
      const body = edit(current);
      if (body === current) return current;
      try {
        const saved = await put<Snapshot>(url, body);
        assertCurrent();
        byKey.value[key] = saved;
        return saved;
      } catch (error) {
        assertCurrent();
        if (typeof error === 'object' && error !== null && 'status' in error && error.status === 409) {
          // Refresh for the next action. Replaying a stale merge could discard a remote edit.
          delete byKey.value[key];
          await read();
        }
        throw error;
      }
    }
    const previous = tails.get(key);
    const next = previous ? previous.then(run, run) : run();
    tails.set(key, next);
    return next.finally(() => {
      if (tails.get(key) === next) tails.delete(key);
    });
  }

  function load(scope: DurationChartScope, scopeKey: string) {
    return enqueue(scope, scopeKey, undefined, true);
  }

  function ensureLoaded(scope: DurationChartScope, scopeKey: string) {
    return enqueue(scope, scopeKey);
  }

  function hidePlan(scope: DurationChartScope, scopeKey: string, planId: number) {
    return enqueue(scope, scopeKey, current => current.hiddenPlanIds.includes(planId) ? current : {
      ...current,
      hiddenPlanIds: [...current.hiddenPlanIds, planId],
    });
  }

  function restorePlan(scope: DurationChartScope, scopeKey: string, planId: number) {
    return enqueue(scope, scopeKey, current => !current.hiddenPlanIds.includes(planId) ? current : {
      ...current,
      hiddenPlanIds: current.hiddenPlanIds.filter(id => id !== planId),
    });
  }

  function mergePlans(scope: DurationChartScope, scopeKey: string, label: string, planIds: number[]) {
    const merge = { label: label.trim(), planIds: [...new Set(planIds)] };
    return enqueue(scope, scopeKey, current => {
      if (!merge.label || merge.planIds.length < 2) return current;
      const retained = current.merges.filter(group => !group.planIds.some(id => merge.planIds.includes(id)));
      return { ...current, merges: [...retained, merge] };
    });
  }

  function unmerge(scope: DurationChartScope, scopeKey: string, mergeIndex: number) {
    // The UI index belongs to the snapshot the user saw, not the next queued snapshot.
    const displayed = getPrefs(scope, scopeKey).merges[mergeIndex];
    return enqueue(scope, scopeKey, current => {
      const index = displayed ? current.merges.findIndex(group => sameMerge(group, displayed)) : mergeIndex;
      if (index < 0 || index >= current.merges.length) return current;
      return { ...current, merges: current.merges.filter((_, i) => i !== index) };
    });
  }

  function clear() {
    session++;
    byKey.value = {};
    tails.clear();
  }

  return { byKey, getPrefs, isLoaded, load, ensureLoaded, hidePlan, restorePlan, mergePlans, unmerge, clear };
});
