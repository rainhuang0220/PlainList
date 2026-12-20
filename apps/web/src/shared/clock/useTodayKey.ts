import { onScopeDispose, readonly, ref } from 'vue';
import { getAppDayClock } from './localDayClock';

/** The app owns the one midnight timer. Individual views only subscribe. */
export function useTodayKey(clock = getAppDayClock()) {
  const today = ref(clock.todayKey());
  onScopeDispose(clock.subscribe(key => { today.value = key; }));
  return readonly(today);
}
