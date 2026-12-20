import type { PlanBatch, PlanRecord, PlanType, TrashedPlan } from '@plainlist/shared';
import { sortPlansByTime } from '@plainlist/shared';
import { defineStore } from 'pinia';
import { ref, watch } from 'vue';
import { useAuthStore } from '@/features/auth/model/useAuthStore';
import { useApi } from '@/shared/api/useApi';

export const usePlansStore = defineStore('plans', () => {
  const { del, get, patch, post } = useApi();
  const auth = useAuthStore();
  const plans = ref<PlanRecord[]>([]);

  const loaded = ref(false);
  const loading = ref(false);
  const error = ref('');
  let generation = 0;
  let revision = 0;
  let readVersion = 0;
  // Keep tombstones as well as changes. A delayed full-list reply must not
  // recreate a deleted plan or erase a concurrent addition or undo.
  const changes = new Map<number, { started: number; published: number }>();
  const pendingKeys = new Map<string, string>();

  // A lost response may already have committed. Reuse its key only for the
  // identical request in this session. A new successful submission gets a new key.
  async function submit<T>(path: string, payload: object) {
    const key = JSON.stringify([path, payload]);
    const operationId = pendingKeys.get(key) ?? Array.from(crypto.getRandomValues(new Uint8Array(16)),
      byte => byte.toString(16).padStart(2, '0')).join('');
    pendingKeys.set(key, operationId);
    const forget = () => {
      if (pendingKeys.get(key) === operationId) pendingKeys.delete(key);
    };
    try {
      const result = await post<T>(path, { ...payload, operationId });
      forget();
      return result;
    } catch (error) {
      // A rejected request has no ambiguous outcome. A timeout still does.
      const status = (error as { status?: number })?.status;
      if (status === 400 || status === 409) forget();
      throw error;
    }
  }

  function beginWrite() {
    return { owner: generation, started: ++revision };
  }

  function assertOwner(owner: number) {
    if (owner !== generation) throw new DOMException('登录已变化。', 'AbortError');
  }

  function applyChange(write: ReturnType<typeof beginWrite>, id: number, row?: PlanRecord) {
    assertOwner(write.owner);
    if ((changes.get(id)?.started ?? 0) > write.started) return;
    const next = plans.value.filter(plan => plan.id !== id);
    if (row) next.push(row);
    changes.set(id, { started: write.started, published: ++revision });
    plans.value = sortPlansByTime(next);
  }

  // Merge only the writes acknowledged since this request began. The rest
  // of the snapshot (including changes on another device) is authoritative.
  function reconcile(rows: PlanRecord[], started: number) {
    const next = new Map(rows.map(row => [row.id, row]));
    const current = new Map(plans.value.map(row => [row.id, row]));
    for (const [id, change] of changes) {
      if (change.published <= started) continue;
      const row = current.get(id);
      if (row) next.set(id, row);
      else next.delete(id);
    }
    plans.value = sortPlansByTime([...next.values()]);
  }

  async function fetch() {
    const version = ++readVersion;
    const started = ++revision;
    loading.value = true;
    error.value = '';
    try {
      const result = await get<PlanRecord[]>('/plans');
      if (version !== readVersion) return;
      reconcile(result, started);
      loading.value = false;
      loaded.value = true;
    } catch (cause) {
      if (version !== readVersion) return;
      loading.value = false;
      error.value = cause instanceof Error ? cause.message : '计划加载失败';
      throw cause;
    }
  }

  async function add(
    name: string,
    type: PlanType,
    time: string,
    scheduledDate?: string,
    description?: string,
    durationMinutes?: number | null,
  ) {
    const payload: {
      name: string;
      type: PlanType;
      time: string;
      scheduledDate?: string;
      description?: string;
      durationMinutes?: number | null;
    } = { name, type, time };

    if (type === 'todo' && scheduledDate) {
      payload.scheduledDate = scheduledDate;
    }
    if (description) {
      payload.description = description;
    }
    if (durationMinutes !== undefined) {
      payload.durationMinutes = durationMinutes;
    }

    const write = beginWrite();
    const createdPlan = await submit<PlanRecord>('/plans', payload);
    applyChange(write, createdPlan.id, createdPlan);
    return createdPlan;
  }

  async function update(id: number, updates: {
    name?: string;
    description?: string | null;
    type?: PlanType;
    time?: string;
    durationMinutes?: number | null;
  }) {
    const write = beginWrite();
    const updatedPlan = await patch<PlanRecord>(`/plans/${id}`, updates);
    applyChange(write, id, updatedPlan);
    return updatedPlan;
  }

  function impact(id: number) {
    return get<PlanRecord>(`/plans/${id}/impact`);
  }

  function trash() {
    return get<TrashedPlan[]>('/plans/trash');
  }

  async function stop(id: number, day: string) {
    const write = beginWrite();
    const changed = await post<PlanRecord>(`/plans/${id}/stop`, { day });
    applyChange(write, id, changed);
  }

  async function restore(id: number, source: 'stopped' | 'trash') {
    const write = beginWrite();
    const restored = await post<PlanRecord>(`/plans/${id}/restore`, { source });
    applyChange(write, id, restored);
  }

  async function remove(id: number, checkedDays: number) {
    const write = beginWrite();
    await del<{ ok: true }>(`/plans/${id}?checkedDays=${checkedDays}`);
    applyChange(write, id);
  }

  async function commitBatch(payload: Omit<PlanBatch, 'operationId'>) {
    const write = beginWrite();
    const existing = new Set(plans.value.map(plan => plan.id));
    const result = await submit<PlanRecord[]>('/plans/batch', payload);
    assertOwner(write.owner);
    reconcile(result, write.started);
    const published = ++revision;
    // Batch writes insert new IDs and remove only explicitly previewed tasks.
    // Do not mark unrelated members of the returned snapshot as edits.
    for (const { id } of [...payload.expected, ...result.filter(row => !existing.has(row.id))]) {
      if ((changes.get(id)?.published ?? 0) <= write.started) {
        changes.set(id, { started: write.started, published });
      }
    }
  }

  function clear() {
    generation++;
    readVersion++;
    changes.clear();
    pendingKeys.clear();
    loaded.value = false;
    loading.value = false;
    error.value = '';
    plans.value = [];
  }

  watch(() => auth.sessionVersion, clear, { flush: 'sync' });

  return {
    plans, loaded, loading, error,
    trash, impact, stop, restore,
    fetch,
    add,
    update,
    remove,
    commitBatch,
    clear,
  };
});
