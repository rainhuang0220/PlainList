import { onMounted, onUnmounted } from 'vue';

/** Android can emit focus, resume and visibilitychange together. */
export function useReviewRefresh(refresh: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  function schedule() {
    clearTimeout(timer);
    if (!document.hidden) timer = setTimeout(refresh, 80);
  }
  const events = ['pageshow', 'focus', 'plainlist:resume'];
  onMounted(() => {
    for (const event of events) window.addEventListener(event, schedule);
    document.addEventListener('visibilitychange', schedule);
  });
  onUnmounted(() => {
    clearTimeout(timer);
    for (const event of events) window.removeEventListener(event, schedule);
    document.removeEventListener('visibilitychange', schedule);
  });
}
