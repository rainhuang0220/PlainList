// Android may resize the entire WebView, only its visual viewport or neither.
// Subtract space the layout already lost before moving fixed overlays.
export function trackNativeViewport() {
  const root = document.documentElement;
  let height = 0;
  let normal = window.innerHeight;
  let width = window.innerWidth;
  let scheduled = 0;
  function refresh() {
    if (scheduled) return;
    scheduled = requestAnimationFrame(() => {
      scheduled = 0;
      const resized = window.innerWidth !== width;
      width = window.innerWidth;
      if (!height || resized) normal = window.innerHeight;
      const viewport = window.visualViewport;
      const lost = Math.max(0, normal - window.innerHeight);
      const covered = viewport && viewport.scale === 1
        ? Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop) : 0;
      const inset = height ? Math.max(0, covered, height - lost) : 0;
      root.style.setProperty('--pl-keyboard-inset', Math.round(inset) + 'px');
      root.classList.toggle('pl-editing', height > 0);
      const field = document.activeElement;
      if (height && field instanceof HTMLElement && field.matches('input,textarea,[contenteditable]')) {
        const bounds = field.getBoundingClientRect();
        if (bounds.bottom > window.innerHeight - inset - 8 || bounds.top < 12) {
          field.scrollIntoView({ block: 'center', behavior: 'instant' });
        }
      }
    });
  }
  window.addEventListener('resize', refresh);
  window.visualViewport?.addEventListener('resize', refresh);
  document.addEventListener('focusin', refresh);
  return {
    visible: () => height > 0,
    set(value: number) {
      height = Math.max(0, value);
      root.style.setProperty('--keyboard-height', height + 'px');
      refresh();
    },
  };
}
