import { onScopeDispose } from 'vue';
import { getAppDayClock } from '@/shared/clock/localDayClock';

// Android sends active, resume, visibility and focus for the same transition.
// Pause synchronously before async permission callbacks can schedule stale alerts.
export function useForegroundRefresh(prepare: () => boolean, refresh: () => Promise<void>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let again = false;
  let disposed = false;
  let background = false;
  const hide = () => { background = true; clearTimeout(timer); };
  const schedule = () => {
    if (disposed || !prepare()) return;
    clearTimeout(timer);
    timer = setTimeout(async () => {
      if (running) { again = true; return; }
      running = true;
      try { await refresh(); }
      finally {
        running = false;
        if (again && !background) schedule();
        again = false;
      }
    }, 100);
  };
  const wake = () => {
    if (document.visibilityState === 'hidden') return;
    if (running && !background) return;
    background = false;
    schedule();
  };
  const visibility = () => document.visibilityState === 'hidden' ? hide() : wake();
  const events = ['focus', 'pageshow', 'online', 'plainlist:resume'];
  for (const event of events) window.addEventListener(event, wake);
  document.addEventListener('visibilitychange', visibility);
  window.addEventListener('plainlist:background', hide);
  const unsubscribe = getAppDayClock().subscribe(() => {
    if (!background && document.visibilityState !== 'hidden') schedule();
  });
  onScopeDispose(() => {
    disposed = true;
    clearTimeout(timer);
    unsubscribe();
    for (const event of events) window.removeEventListener(event, wake);
    document.removeEventListener('visibilitychange', visibility);
    window.removeEventListener('plainlist:background', hide);
  });
}
