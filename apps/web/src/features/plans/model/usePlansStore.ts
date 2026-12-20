import type { PlanBatch, PlanRecord, PlanType, TrashedPlan } from '@plainlist/shared';
import { sortPlansByTime } from '@plainlist/shared';
import { defineStore } from 'pinia';
import { ref } from 'vue';
import { useApi } from '@/shared/api/useApi';

export const usePlansStore = defineStore('plans', () => {
  const { del, get, patch, post } = useApi();
  const plans = ref<PlanRecord[]>([]);

  const loaded = ref(false);
  const loading = ref(false);
  const error = ref('');
  let readVersion = 0;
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

  function publish(next: PlanRecord[]) {
    readVersion++;
    plans.value = sortPlansByTime(next);
    loading.value = false;
  }

  async function fetch() {
    const version = ++readVersion;
    loading.value = true;
    error.value = '';
    try {
      const result = await get<PlanRecord[]>('/plans');
      if (version !== readVersion) return;
      publish(result);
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

    const createdPlan = await submit<PlanRecord>('/plans', payload);
    const withoutDuplicate = plans.value.filter((plan) => plan.id !== createdPlan.id);
    publish([...withoutDuplicate, createdPlan]);
    return createdPlan;
  }

  async function update(id: number, updates: {
    name?: string;
    description?: string | null;
    type?: PlanType;
    time?: string;
    durationMinutes?: number | null;
  }) {
    const updatedPlan = await patch<PlanRecord>(`/plans/${id}`, updates);
    publish(plans.value.map((plan) => plan.id === id ? updatedPlan : plan));
    return updatedPlan;
  }

  function impact(id: number) {
    return get<PlanRecord>(`/plans/${id}/impact`);
  }

  function trash() {
    return get<TrashedPlan[]>('/plans/trash');
  }

  async function stop(id: number, day: string) {
    const changed = await post<PlanRecord>(`/plans/${id}/stop`, { day });
    publish(plans.value.map(plan => plan.id === id ? changed : plan));
  }

  async function restore(id: number, source: 'stopped' | 'trash') {
    const restored = await post<PlanRecord>(`/plans/${id}/restore`, { source });
    publish([...plans.value.filter(plan => plan.id !== id), restored]);
  }

  async function remove(id: number, checkedDays: number) {
    await del<{ ok: true }>(`/plans/${id}?checkedDays=${checkedDays}`);
    publish(plans.value.filter((plan) => plan.id !== id));
  }

  async function commitBatch(payload: Omit<PlanBatch, 'operationId'>) {
    const result = await submit<PlanRecord[]>('/plans/batch', payload);
    publish(result);
  }

  function clear() {
    readVersion++;
    pendingKeys.clear();
    loaded.value = false;
    loading.value = false;
    error.value = '';
    plans.value = [];
  }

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
