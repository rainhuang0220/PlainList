import type {
  UserProfileAnalyzeResponse,
  UserProfileEvidenceRecord,
  UserProfileResponse,
  UserProfileTraitRecord,
} from '@plainlist/shared';
import { defineStore } from 'pinia';
import { reactive, ref, watch } from 'vue';
import { useAuthStore } from '@/features/auth/model/useAuthStore';
import { useApi } from '@/shared/api/useApi';

export const useUserProfileStore = defineStore('userProfile', () => {
  const { get, patch, post } = useApi();

  type Edit = Pick<UserProfileTraitRecord, 'title' | 'impactRatio'> & { userSummary: string };
  const drafts = reactive<Record<number, Edit>>({});
  const base = new Map<number, Edit>();
  let readId = 0;
  let sourceRevision = 0;
  const changed = new Map<number, number>();
  let revision = 0;
  function editFor(trait: UserProfileTraitRecord) {
    const id = trait.id;
    const previous = base.get(id);
    const next = { title: trait.title, userSummary: trait.userSummary ?? trait.generatedSummary, impactRatio: trait.impactRatio };
    const draft = drafts[id] ??= { ...next };
    if (previous) {
      if (draft.title === previous.title) draft.title = next.title;
      if (draft.userSummary === previous.userSummary) draft.userSummary = next.userSummary;
      if (draft.impactRatio === previous.impactRatio) draft.impactRatio = next.impactRatio;
    }
    base.set(id, next);
    return draft;
  }

  const traits = ref<UserProfileTraitRecord[]>([]);
  const lastRun = ref<UserProfileResponse['lastRun']>(null);
  const loading = ref(false);
  const analyzing = ref(false);
  const saving = ref(false);
  const error = ref('');

  async function fetch() {
    const request = ++readId;
    const before = revision;
    loading.value = true;
    error.value = '';
    try {
      const response = await get<UserProfileResponse>('/user-profile');
      if (request !== readId) return response;
      const received = new Set(response.traits.map(trait => trait.id));
      for (const id of base.keys()) {
        if (!received.has(id)) discardAutoDraft(id);
      }
      traits.value = response.traits.map(trait => (changed.get(trait.id) ?? 0) > before
        ? traits.value.find(item => item.id === trait.id) ?? trait : trait);
      traits.value.forEach(editFor);
      lastRun.value = response.lastRun ?? null;
      return response;
    } catch (caughtError) {
      if (request === readId) {
        invalidateSuggestions();
        error.value = caughtError instanceof Error ? caughtError.message : 'Failed to load user profile';
      }
      throw caughtError;
    } finally {
      if (request === readId) loading.value = false;
    }
  }

  async function analyze(): Promise<UserProfileAnalyzeResponse> {
    const started = sourceRevision;
    analyzing.value = true;
    error.value = '';
    try {
      const result = await post<UserProfileAnalyzeResponse>('/user-profile/analyze', {});
      if (started === sourceRevision) await fetch();
      return result;
    } catch (caughtError) {
      if (started === sourceRevision) {
        invalidateSuggestions();
        error.value = caughtError instanceof Error ? caughtError.message : 'Failed to analyze user profile';
      }
      throw caughtError;
    } finally {
      analyzing.value = false;
    }
  }

  async function updateTrait(id: number, payload: {
    title?: string;
    userSummary?: string | null;
    impactRatio?: number;
    enabled?: boolean;
    resetOverrides?: boolean;
  }) {
    const started = sourceRevision;
    saving.value = true;
    error.value = '';
    try {
      const updated = await patch<UserProfileTraitRecord>(`/user-profile/${id}`, payload);
      if (started !== sourceRevision) return;
      changed.set(id, ++revision);
      if (payload.resetOverrides) delete drafts[id];
      editFor(updated);
      traits.value = traits.value.map((trait) => (trait.id === id ? updated : trait));
      return updated;
    } catch (caughtError) {
      error.value = caughtError instanceof Error ? caughtError.message : 'Failed to update user profile';
      throw caughtError;
    } finally {
      saving.value = false;
    }
  }

  async function fetchEvidence(id: number): Promise<UserProfileEvidenceRecord[]> {
    return get<UserProfileEvidenceRecord[]>(`/user-profile/${id}/evidence`);
  }

  function discardAutoDraft(id: number) {
    const draft = drafts[id];
    const previous = base.get(id);
    if (!draft || !previous) return;
    if (draft.userSummary === previous.userSummary) draft.userSummary = previous.userSummary = '';
    if (draft.title === previous.title) draft.title = previous.title = '';
    if (draft.impactRatio === previous.impactRatio) draft.impactRatio = previous.impactRatio = 0;
  }

  // Hide cached suggestions before a new read, including when that read fails.
  // Keep unsaved edits separate from the previous automatic defaults.
  function invalidateSuggestions() {
    sourceRevision++;
    readId++;
    loading.value = false;
    for (const id of base.keys()) discardAutoDraft(id);
    traits.value = [];
    lastRun.value = null;
    changed.clear();
  }

  function clear() {
    sourceRevision++;
    readId++;
    changed.clear();
    base.clear();
    for (const key of Object.keys(drafts)) delete drafts[Number(key)];
    traits.value = [];
    lastRun.value = null;
    loading.value = false;
    analyzing.value = false;
    saving.value = false;
    error.value = '';
  }

  const auth = useAuthStore();
  watch(() => auth.sessionVersion, clear, { flush: 'sync' });

  return {
    invalidateSuggestions,
    traits,
    drafts,
    editFor,
    lastRun,
    loading,
    analyzing,
    saving,
    error,
    fetch,
    analyze,
    updateTrait,
    fetchEvidence,
    clear,
  };
});
