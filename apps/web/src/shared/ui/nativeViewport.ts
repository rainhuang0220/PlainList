// Android may resize the entire WebView, only its visual viewport or neither.
// Subtract space the layout already lost before moving fixed overlays.
export function trackNativeViewport() {
  const root = document.documentElement;
  let height = 0;
  let normal: number | undefined = window.innerHeight;
  let width = window.innerWidth;
  let lastLayout = window.innerHeight;
  let layoutResized = false;
  let scheduled = 0;
  function refresh() {
    if (scheduled) return;
    scheduled = requestAnimationFrame(() => {
      scheduled = 0;
      const field = document.activeElement;
      const editing = field instanceof HTMLElement && field.matches('input,textarea,[contenteditable]');
      const layout = window.innerHeight;
      const viewport = window.visualViewport;
      const visible = viewport?.scale === 1 ? viewport : null;
      const top = visible?.offsetTop ?? 0;
      const covered = visible ? Math.max(0, layout - visible.height - top) : 0;

      // A resize can precede keyboardWillShow. Keep the last unoccluded
      // layout while an input is focused, even before the native callback.
      if (!height && !editing) {
        normal = layout;
        layoutResized = false;
      } else if (window.innerWidth !== width) {
        // Rotation swaps the stable dimensions. A split screen may have no
        // known baseline at all; retain the observed resize mode in that case.
        normal = window.innerWidth === normal ? width : undefined;
        if (normal === undefined && layout < lastLayout) layoutResized = true;
      } else if (!height && !covered && (normal === undefined ? layout > lastLayout : layout >= normal)) {
        normal = layout;
        layoutResized = false;
      }
      width = window.innerWidth;
      lastLayout = layout;
      const lost = normal === undefined ? 0 : Math.max(0, normal - layout);
      if (normal !== undefined && height) layoutResized = lost > 0;
      const unaccounted = normal === undefined && layoutResized ? 0 : Math.max(0, height - lost);
      const inset = height || editing ? Math.max(covered, unaccounted - top) : 0;
      const available = Math.max(0, layout - inset - top);
      root.style.setProperty('--pl-keyboard-inset', Math.round(inset) + 'px');
      root.style.setProperty('--pl-visible-height', Math.floor(available) + 'px');
      root.classList.toggle('pl-short-viewport', available < 360);
      root.classList.toggle('pl-editing', height > 0 || inset > 0);
      if ((height || inset) && editing) {
        const bounds = field.getBoundingClientRect();
        if (bounds.bottom > layout - inset - 8 || bounds.top < top + 12) {
          field.scrollIntoView({ block: 'center', behavior: 'instant' });
        }
      }
    });
  }
  window.addEventListener('resize', refresh);
  window.visualViewport?.addEventListener('resize', refresh);
  window.visualViewport?.addEventListener('scroll', refresh);
  document.addEventListener('focusin', refresh);
  document.addEventListener('focusout', refresh);
  refresh();
  return {
    visible: () => height > 0,
    set(value: number) {
      height = Math.max(0, value);
      root.style.setProperty('--keyboard-height', height + 'px');
      refresh();
    },
  };
}
