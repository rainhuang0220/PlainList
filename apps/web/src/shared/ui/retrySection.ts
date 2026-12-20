import type { Component } from 'vue';

const sections: Record<string, string> = {
  s1: 'ClockSection', s2: 'PlansSection', s3: 'WeekSection', s4: 'TrackerSection', s5: 'CalendarSection',
};

// Chromium retains failed imports in the document's module map. Retry the
// exact same build's entry under a fresh URL, never a URL from an error string.
export async function retrySection(id: string, attempt: number, loader: () => Promise<{ default: Component }>) {
  const name = sections[id];
  const base = new URL('.', import.meta.url).href;
  const links = Array.from(document.head.querySelectorAll<HTMLLinkElement>('link[href]'));
  function asset(rel: string, ext: string) {
    return links.find(link => link.rel === rel && link.href.startsWith(base + name + '-')
      && new RegExp('^' + name + '-[a-zA-Z0-9_-]+\\.' + ext + '$').test(link.href.slice(base.length).split('?')[0]));
  }
  const css = asset('stylesheet', 'css');
  if (css && !css.sheet) {
    await new Promise<void>((resolve, reject) => {
      css.onload = () => resolve();
      css.onerror = () => reject(new Error('样式暂不可用'));
      const url = new URL(css.href);
      url.searchParams.set('retry', String(attempt));
      css.href = url.href;
    });
  }
  const script = asset('modulepreload', 'js');
  if (!script) return loader();
  const entry = new URL(script.href);
  entry.searchParams.set('retry', String(attempt));
  return import(/* @vite-ignore */ entry.href);
}
