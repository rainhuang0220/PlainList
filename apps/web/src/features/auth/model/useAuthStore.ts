import { setBusinessZone } from '@/shared/clock/businessTime';
import { getAppDayClock } from '@/shared/clock/localDayClock';
import { defineStore } from 'pinia';
import { computed, ref, shallowRef } from 'vue';
import { clearToken, getToken, setToken } from '@/shared/auth/tokenStorage';

export const useAuthStore = defineStore('auth', () => {
  const token = ref<string | null>(null);
  const currentUser = ref<string | null>(null);
  const userId = ref<number | null>(null);
  const isAdmin = ref(false);
  const expired = ref(false);
  const isLoggedIn = computed(() => Boolean(token.value && currentUser.value));
  const sessionVersion = ref(0);
  const controller = shallowRef(new AbortController());
  const sessionSignal = computed(() => controller.value.signal);
  let storage = Promise.resolve();

  function persist(action: () => Promise<void>) {
    // A slow native Preferences.set must not restore a token after logout.
    storage = storage.catch(() => {}).then(action);
    return storage;
  }

  async function hydrateFromStorage() {
    const version = sessionVersion.value;
    const saved = await getToken();
    if (version === sessionVersion.value) token.value = saved;
  }

  function setAuth(nextToken: string, user: string, admin: boolean, id?: number, timeZone?: string) {
    setBusinessZone(timeZone);
    getAppDayClock().handleForeground();
    controller.value.abort();
    controller.value = new AbortController();
    sessionVersion.value++;
    userId.value = id && Number.isSafeInteger(id) && id > 0 ? id : null;
    expired.value = false;
    token.value = nextToken;
    currentUser.value = user;
    isAdmin.value = admin;
    return persist(() => setToken(nextToken));
  }

  function logout() {
    controller.value.abort();
    sessionVersion.value++;
    token.value = null;
    currentUser.value = null;
    userId.value = null;
    isAdmin.value = false;
    return persist(clearToken);
  }

  return {
    expired, token, currentUser, userId, isAdmin, isLoggedIn, sessionVersion, sessionSignal,
    hydrateFromStorage, setAuth, logout,
  };
});
