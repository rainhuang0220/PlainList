import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { useAuthStore } from '@/features/auth/model/useAuthStore';
import { useMarketplaceStore } from './useMarketplaceStore';

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), del: vi.fn() }));
vi.mock('@/shared/api/useApi', () => ({ useApi: () => api }));

function delayed<T>() {
  let finish!: (value: T) => void;
  const promise = new Promise<T>(resolve => { finish = resolve; });
  return { finish, promise };
}

describe('marketplace selection and operations', () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.resetAllMocks();
  });

  it('publishes only the newest selection including its metadata and manifest', async () => {
    const a = delayed<{ id: string }>();
    api.get.mockImplementation(async (path: string) => {
      const [, , , id, resource] = path.split('/');
      if (resource === 'versions') return [{ pluginId: id }];
      if (resource === 'manifest') return { entrypoint: id };
      return id === 'a' ? a.promise : { id };
    });
    const store = useMarketplaceStore();
    await store.loadDetail('start');
    const old = store.loadDetail('a');
    expect(store.currentDetail).toBeNull();
    expect(store.detailLoading).toBe(true);
    await store.loadDetail('b');
    a.finish({ id: 'a' });
    await old;
    expect(store.currentDetail?.id).toBe('b');
    expect(store.currentVersions[0].pluginId).toBe('b');
    expect(store.currentManifest?.entrypoint).toBe('b');
    expect(store.detailLoading).toBe(false);
    expect(store.detailError).toBeNull();
  });

  it('rejects mismatched metadata and cancels outstanding details on return to the list', async () => {
    const store = useMarketplaceStore();
    api.get.mockResolvedValueOnce({ id: 'b' }).mockResolvedValueOnce([]).mockResolvedValueOnce({});
    await store.loadDetail('a');
    expect(store.detailError).toBeTruthy();
    expect(store.currentDetail).toBeNull();
    api.get.mockResolvedValueOnce({ id: 'a' }).mockResolvedValueOnce([]).mockResolvedValueOnce({});
    const request = store.loadDetail('a');
    store.clearDetail();
    await request;
    expect(store.currentDetail).toBeNull();
    expect(store.detailLoading).toBe(false);
    expect(store.detailError).toBeNull();
  });

  it('drops late results without cancelling a newer search or an independent detail request', async () => {
    const a = delayed<unknown>();
    const b = delayed<unknown>();
    api.get.mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise).mockRejectedValue(new Error('offline'));
    const store = useMarketplaceStore();
    const old = store.search({ q: 'old' });
    const current = store.search({ q: 'new' });
    await store.loadDetail('a');
    expect(store.detailError).toBeTruthy();
    expect(store.loading).toBe(true);
    expect(store.error).toBeNull();
    b.finish({ plugins: [{ id: 'b' }] });
    await current;
    a.finish({ plugins: [{ id: 'a' }] });
    await old;
    expect(store.searchResult.plugins[0].id).toBe('b');
    expect(store.loading).toBe(false);
  });

  it('preserves installed state after refresh failure and retries the read alone', async () => {
    const store = useMarketplaceStore();
    api.get.mockResolvedValueOnce([{ pluginId: 'a', enabled: true }])
      .mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([]);
    await store.loadMyPlugins();
    await store.uninstall('a');
    expect(store.isInstalled('a')).toBe(true);
    expect(store.pluginsError).toBeTruthy();
    await store.loadMyPlugins();
    expect(store.isInstalled('a')).toBe(false);
    expect(store.pluginsError).toBeNull();
    expect(api.del).toHaveBeenCalledTimes(1);
  });

  it.each(['disable', 'uninstall'])('stops desktop FishTime before %s removes its controls', async action => {
    const stop = delayed<string>();
    const fishTime = vi.fn(() => stop.promise);
    vi.stubGlobal('window', { plainlistDesktop: { fishTime, platform: 'darwin' } });
    const auth = useAuthStore();
    auth.userId = 7;
    auth.token = 'alpha';
    const store = useMarketplaceStore();
    api.get.mockResolvedValue([]);
    store.myPlugins = [{ pluginId: 'fishtime', version: '1', settings: {}, enabled: true, installedAt: '2026-01-01' }];
    store.availableManifests = [{ id: 'fishtime', name: 'FishTime', category: 'widget' }];
    expect(store.installedWidgets).toHaveLength(1);
    const write = action === 'disable' ? store.toggle('fishtime', false) : store.uninstall('fishtime');
    expect(fishTime).toHaveBeenCalledWith(7, 'alpha', 'stop');
    expect(store.installedWidgets).toHaveLength(0);
    expect(api.del).not.toHaveBeenCalled();
    expect(api.post).not.toHaveBeenCalled();
    stop.finish('off');
    await write;
    if (action === 'disable') expect(api.post).toHaveBeenCalledWith('/marketplace/my-plugins/fishtime/toggle', { enabled: false });
    else expect(api.del).toHaveBeenCalledWith('/marketplace/my-plugins/fishtime');
  });

  it('keeps the controls available if local shutdown fails and never starts sampling on enable', async () => {
    const fishTime = vi.fn().mockRejectedValueOnce(new Error('storage error'));
    vi.stubGlobal('window', { plainlistDesktop: { fishTime, platform: 'darwin' } });
    const auth = useAuthStore();
    auth.userId = 7;
    auth.token = 'alpha';
    const store = useMarketplaceStore();
    api.get.mockResolvedValue([]);
    await expect(store.uninstall('fishtime')).rejects.toThrow('storage error');
    expect(api.del).not.toHaveBeenCalled();
    await store.toggle('fishtime', true);
    expect(fishTime).toHaveBeenCalledTimes(1);
    expect(api.post).toHaveBeenCalledWith('/marketplace/my-plugins/fishtime/toggle', { enabled: true });
  });

  it('discards a pending subscription change if the account switches during local stop', async () => {
    const local = delayed<string>();
    vi.stubGlobal('window', { plainlistDesktop: { fishTime: () => local.promise } });
    vi.stubGlobal('document', { documentElement: { style: { setProperty: vi.fn() } } });
    vi.stubGlobal('requestAnimationFrame', vi.fn());
    const auth = useAuthStore();
    auth.userId = 7;
    auth.token = 'alpha';
    const store = useMarketplaceStore();
    const pending = store.toggle('fishtime', false);
    store.clear();
    local.finish('off');
    await pending;
    expect(api.post).not.toHaveBeenCalled();
  });

  it('allows web-only FishTime deactivation when no desktop bridge exists', async () => {
    api.get.mockResolvedValue([]);
    await useMarketplaceStore().uninstall('fishtime');
    expect(api.del).toHaveBeenCalledWith('/marketplace/my-plugins/fishtime');
  });
});

it('fetches only enabled widget manifests, keeps errors actionable and retries a single failed item', async () => {
  setActivePinia(createPinia());
  vi.stubGlobal('window', { location: { origin: 'https://app.invalid', protocol: 'https:' } });
  const plans = ['missing', 'ok', 'off'].map(id => ({ pluginId: id, name: id, category: 'widget', enabled: id !== 'off' }));
  api.get.mockReset();
  let fail = true;
  api.get.mockImplementation(async (path: string) => {
    if (path === '/marketplace/my-plugins') return plans;
    if (path.includes('missing') && fail) throw new Error('service unavailable');
    return { widgetUrl: '/widget/demo/' };
  });
  const store = useMarketplaceStore();
  await store.loadMyPlugins();
  await store.loadAvailableManifests();
  expect(store.installedWidgets.map(p => p.id)).toEqual(['missing', 'ok']);
  expect(store.installedWidgets[0].widgetUrl).toBeUndefined();
  expect(api.get).toHaveBeenCalledTimes(3);
  fail = false;
  await store.loadAvailableManifests('missing');
  expect(api.get).toHaveBeenCalledTimes(4);
  expect(store.installedWidgets[0].widgetUrl).toBe('https://app.invalid/widget/demo/');
  vi.unstubAllGlobals();
});

it('retrying one widget does not discard other manifests still loading', async () => {
  setActivePinia(createPinia());
  vi.stubGlobal('window', { location: { origin: 'https://app.invalid', protocol: 'https:' } });
  const slow = delayed<{ widgetUrl: string }>();
  api.get.mockReset();
  api.get.mockImplementation(async (path: string) => {
    if (path === '/marketplace/my-plugins') return ['first', 'second'].map(pluginId => ({ pluginId, category: 'widget', enabled: true }));
    if (path.includes('second')) return slow.promise;
    return { widgetUrl: '/widget/first/' };
  });
  try {
    const store = useMarketplaceStore();
    await store.loadMyPlugins();
    const loading = store.loadAvailableManifests();
    await store.loadAvailableManifests('first');
    slow.finish({ widgetUrl: '/widget/second/' });
    await loading;
    expect(store.installedWidgets.map(p => p.widgetUrl)).toEqual([
      'https://app.invalid/widget/first/', 'https://app.invalid/widget/second/',
    ]);
  } finally { vi.unstubAllGlobals(); }
});

describe('resume from the failed read after a committed change', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.resetAllMocks();
    vi.stubGlobal('window', { location: { origin: 'https://app.invalid', protocol: 'https:' } });
    vi.stubGlobal('document', { documentElement: { style: { setProperty: vi.fn() } } });
    vi.stubGlobal('requestAnimationFrame', vi.fn());
  });
  afterEach(() => vi.unstubAllGlobals());

  it('rebuilds navigation on subscription retry without a second install', async () => {
    const store = useMarketplaceStore();
    api.get.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([
      { pluginId: 'demo', category: 'widget', enabled: true },
    ]).mockResolvedValueOnce({ widgetUrl: '/widget/demo/' });
    await store.install('demo');
    expect(store.pluginsError).toBeTruthy();
    await store.loadMyPlugins();
    expect(store.installedWidgets[0]?.widgetUrl).toBe('https://app.invalid/widget/demo/');
    expect(api.post).toHaveBeenCalledTimes(1);
  });

  it('keeps the prior palette until the saved theme can be resolved, retrying the resource only', async () => {
    const store = useMarketplaceStore();
    const original = { ...store.themeVars };
    const night = { ...original, '--bg': '#000' };
    store.previewTheme('night', night);
    api.get.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ themes: [] })
      .mockResolvedValueOnce({ themes: [{ id: 'night', vars: night }] });
    await store.saveTheme('night');
    expect(store.themeError).toBeTruthy();
    expect(store.themeVars).toEqual(original);
    expect(store.activeThemeId).toBe('default');
    expect(store.previewing).toBe(false);
    await store.retryTheme();
    expect(store.themeError).toBeTruthy();
    await store.retryTheme();
    expect(store.themeError).toBeNull();
    expect(store.activeThemeId).toBe('night');
    expect(store.themeVars).toEqual(night);
    expect(api.post).toHaveBeenCalledTimes(1);
  });
});
