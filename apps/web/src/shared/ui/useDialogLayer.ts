import { nextTick, onScopeDispose, watch } from 'vue';

type Layer = { panel: HTMLElement; dismiss: () => void };
const layers: Layer[] = [];
let previousOverflow = '';
const focusable = 'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])';

export function dismissTopLayer() {
  const layer = layers[layers.length - 1];
  if (!layer) return false;
  layer.dismiss();
  return true;
}

function onKey(event: KeyboardEvent) {
  const layer = layers[layers.length - 1];
  if (!layer || event.isComposing || event.defaultPrevented) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopImmediatePropagation();
    layer.dismiss();
  } else if (event.key === 'Tab') {
    const items = Array.from(layer.panel.querySelectorAll<HTMLElement>(focusable))
      .filter(el => el.getClientRects().length && !el.closest('[inert],[hidden]'));
    const index = items.indexOf(document.activeElement as HTMLElement);
    if (index < 0 || (event.shiftKey ? index === 0 : index === items.length - 1)) {
      event.preventDefault();
      (items[event.shiftKey ? items.length - 1 : 0] ?? layer.panel).focus();
    }
  }
}

// Native back and Escape dismiss exactly one layer. Teleported popovers
// participate in the same stack as overlays nested in their triggers.
export function useDialogLayer(open: () => boolean, selector: string, dismiss: () => void) {
  if (typeof document === 'undefined') return;
  const stop = watch(open, (visible, _, cleanup) => {
    if (!visible) return;
    const trigger = document.activeElement;
    let layer: Layer | undefined;
    let disposed = false;
    cleanup(() => {
      disposed = true;
      if (!layer) return;
      const top = layer === layers[layers.length - 1];
      layers.splice(layers.indexOf(layer), 1);
      if (!layers.length) {
        document.removeEventListener('keydown', onKey, true);
        document.body.style.overflow = previousOverflow;
      }
      if (!top) return;
      void nextTick(() => {
        if (trigger instanceof HTMLElement && trigger.isConnected && trigger !== document.body) {
          trigger.focus({ preventScroll: true });
        } else {
          (layers[layers.length - 1]?.panel ?? document.querySelector<HTMLElement>('.user-menu-trigger'))?.focus({ preventScroll: true });
        }
      });
    });
    void nextTick(() => {
      if (disposed) return;
      const panel = document.querySelector<HTMLElement>(selector);
      if (!panel) return;
      layer = { panel, dismiss };
      if (!layers.length) {
        previousOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        document.addEventListener('keydown', onKey, true);
      }
      layers.push(layer);
      if (!panel.hasAttribute('tabindex')) panel.tabIndex = -1;
      if (!panel.contains(document.activeElement)) {
        (panel.querySelector<HTMLElement>('[data-initial-focus]') ?? panel).focus({ preventScroll: true });
      }
    });
  }, { immediate: true, flush: 'post' });
  onScopeDispose(stop);
}
