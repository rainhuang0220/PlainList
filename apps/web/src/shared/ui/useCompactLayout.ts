import { onScopeDispose, ref } from 'vue';

export const compactQuery = '(max-width: 760px), (pointer: coarse) and (max-width: 1024px)';

export function useCompactLayout() {
  const media = typeof window !== 'undefined' ? window.matchMedia?.(compactQuery) : undefined;
  const compact = ref(media?.matches ?? false);
  function update() { compact.value = Boolean(media?.matches); }
  media?.addEventListener('change', update);
  onScopeDispose(() => media?.removeEventListener('change', update));
  return compact;
}
