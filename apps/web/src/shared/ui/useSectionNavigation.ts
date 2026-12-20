import { nextTick, onMounted, onUnmounted, reactive, ref, watch, type Ref } from 'vue';

const ids = ['s1', 's2', 's3', 's4', 's5'];
type Position = { section: string; offset: number; depth: number };

export function useSectionNavigation(ready: Ref<boolean>) {
  const activeSection = ref(ids[0]);
  const mounted = reactive(new Set(ids.slice(0, 2)));
  let observer: IntersectionObserver | undefined;
  let frame = 0;
  let pending: Position | null = null;
  const anchor = () => ids.includes(location.hash.slice(1)) ? location.hash.slice(1) : ids[0];
  const current = () => history.state?.plainlist as Position | undefined;

  function position() {
    const section = activeSection.value;
    const el = document.getElementById(section);
    return { section, offset: el ? -el.getBoundingClientRect().top : 0, depth: current()?.depth ?? 0 };
  }

  function reveal(target: Position, smooth = false) {
    if (!ready.value) return;
    pending = target;
    activeSection.value = target.section;
    mounted.add(target.section);
    void nextTick(() => {
      if (target !== pending) return;
      const el = document.getElementById(target.section);
      if (!el || el.dataset.placeholder) return;
      pending = null;
      const title = el.querySelector<HTMLElement>('h1,h2,.sec-tag,.section-title,.week-title') ?? el;
      title.tabIndex = -1;
      title.focus({ preventScroll: true });
      const animate = smooth && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      window.scrollTo({
        top: Math.max(0, window.scrollY + el.getBoundingClientRect().top + target.offset),
        behavior: animate ? 'smooth' : 'instant',
      });
    });
  }

  function loaded(id: string, retried = false) {
    if (pending?.section === id) reveal(pending);
    else if (retried && !pending && id === activeSection.value) {
      reveal({ section: id, offset: 0, depth: current()?.depth ?? 0 });
    }
  }

  function scrollTo(id: string) {
    if (!ready.value || !ids.includes(id)) return;
    const previous = position();
    const changed = location.hash !== '#' + id || previous.section !== id;
    if (changed) {
      const previousUrl = previous.section === ids[0] && !location.hash
        ? location.pathname + location.search : '#' + previous.section;
      history.replaceState({ ...history.state, plainlist: previous }, '', previousUrl);
    }
    const target = { section: id, offset: 0, depth: previous.depth + Number(changed) };
    const method = changed ? 'pushState' : 'replaceState';
    history[method]({ ...history.state, plainlist: target }, '', '#' + id);
    reveal(target, true);
  }

  function restore() {
    const saved = current();
    reveal(saved && ids.includes(saved.section) ? saved : { section: anchor(), offset: 0, depth: 0 });
  }

  function onScroll() {
    if (frame || pending) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (pending) return;
      const edge = (document.querySelector('.app-nav')?.getBoundingClientRect().bottom ?? 52) + 24;
      activeSection.value = [...ids].reverse().find(id => {
        const element = document.getElementById(id);
        return element && element.getBoundingClientRect().top <= edge;
      }) ?? ids[0];
    });
  }

  watch(ready, async value => {
    if (!value) return;
    await nextTick();
    if (!ready.value) return;
    if (location.hash || current()) restore();
    if (typeof IntersectionObserver === 'undefined') {
      ids.forEach(id => mounted.add(id));
      return;
    }
    observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        mounted.add(entry.target.id);
        observer?.unobserve(entry.target);
      }
    }, { rootMargin: '160px 0px' });
    document.querySelectorAll('[data-placeholder]').forEach(el => observer?.observe(el));
  });
  onMounted(() => {
    history.scrollRestoration = 'manual';
    window.addEventListener('popstate', restore);
    window.addEventListener('scroll', onScroll, { passive: true });
  });
  onUnmounted(() => {
    observer?.disconnect();
    cancelAnimationFrame(frame);
    window.removeEventListener('scroll', onScroll);
    window.removeEventListener('popstate', restore);
    history.scrollRestoration = 'auto';
  });
  return { activeSection, mounted, loaded, scrollTo };
}
