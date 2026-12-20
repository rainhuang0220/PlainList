import type {
  MarketplaceSearchResult,
  PluginCategory,
  PluginRegistryEntry,
  PluginVersionEntry,
  PluginVersionManifest,
  ThemeDefinition,
  ThemeVars,
  UserPluginRecord,
} from '@plainlist/shared';
import { DEFAULT_THEME_VARS } from '@plainlist/shared';
import { defineStore } from 'pinia';
import { computed, reactive, ref } from 'vue';
import { useApi } from '@/shared/api/useApi';
import { controlFish, desktopWidgets } from './fishTime';
import { resolveApiOrigin } from '@/shared/api/apiRouting';

declare const __API_BASE_URL__: string;

export const useMarketplaceStore = defineStore('marketplace', () => {
  const { get, post, del } = useApi();

  // --- Marketplace browsing state ---
  const searchResult = ref<MarketplaceSearchResult>({ plugins: [], total: 0, page: 1, pageSize: 20 });
  const currentDetail = ref<PluginRegistryEntry | null>(null);
  const currentVersions = ref<PluginVersionEntry[]>([]);
  const currentManifest = ref<PluginVersionManifest | null>(null);
  const myPlugins = ref<UserPluginRecord[]>([]);
  const loading = ref(false);
  const error = ref<string | null>(null);
  const detailLoading = ref(false);
  const detailError = ref<string | null>(null);
  const pluginsLoading = ref(false);
  const stoppingFish = ref(false);
  const pluginsError = ref<string | null>(null);
  let searchRequest = 0;
  let detailRequest = 0;
  let pluginsRequest = 0;
  let manifestRequest = 0;
  let session = 0;

  // --- Theme state (migrated from old usePluginsStore) ---
  const themeVars = reactive<ThemeVars>({ ...DEFAULT_THEME_VARS });
  let themeRequest = 0;
  let savedThemeId: string | undefined;
  const themeError = ref<string | null>(null);
  const themeLoading = ref(false);
  const activeThemeId = ref<string>('default');
  const previewingThemeId = ref<string | null>(null);
  const previewing = ref(false);
  let savedVars: ThemeVars | null = null;

  // --- Widget state ---
  const availableManifests = ref<Array<{ id: string; name: string; category: string; widgetUrl?: string }>>([]);

  // --- Computed ---
  const installedIds = computed(() => new Set(myPlugins.value.map((p) => p.pluginId)));
  const enabledIds = computed(() => new Set(myPlugins.value.filter((p) => p.enabled).map((p) => p.pluginId)));

  const installedWidgets = computed(() =>
    availableManifests.value.filter(
      (p) => p.category === 'widget' && enabledIds.value.has(p.id)
        && !(stoppingFish.value && p.id === 'fishtime'),
    ),
  );

  function isInstalled(pluginId: string): boolean {
    return installedIds.value.has(pluginId);
  }

  function isEnabled(pluginId: string): boolean {
    return enabledIds.value.has(pluginId);
  }

  // Resolve a widget's iframe URL.
  // - Absolute URLs (http://, https://) are used as-is.
  // - `/widget/` paths are the reverse-proxied public routes (nginx → sidecar)
  //   and must be rooted at the API origin. Using __API_BASE_URL__ (instead
  //   of window.location.origin) keeps them working under Electron's file://,
  //   where the origin would otherwise resolve to "file://".
  // - Any other relative value is treated as relative to the manifest's
  //   origin (e.g. for Vite-served static widgets under
  //   `apps/web/public/widgets/<id>/`).
  function resolveWidgetUrl(pluginId: string, manifestUrl: string): string {
    // Electron: FishTime uses local foreground-app monitor, not cloud WakaTime.
    const desktop = (window as unknown as {
      plainlistDesktop?: { fishtimeLocalUrl?: string };
    }).plainlistDesktop;
    if (pluginId === 'fishtime' && desktop?.fishtimeLocalUrl) {
      return desktop.fishtimeLocalUrl;
    }

    const apiBase = resolveApiOrigin({
      configuredOrigin: typeof __API_BASE_URL__ === 'string' ? __API_BASE_URL__ : '',
      isNative: false,
      protocol: window.location.protocol,
    }) || window.location.origin;
    if (/^https?:\/\//i.test(manifestUrl)) {
      return manifestUrl;
    }
    if (manifestUrl.startsWith('/widget/') || manifestUrl.startsWith('/widgets/')) {
      return `${apiBase}${manifestUrl}`;
    }
    if (manifestUrl.startsWith('/')) {
      return `${window.location.origin}${manifestUrl.replace(/^\/+/, '/')}`;
    }
    // Bare relative path (e.g. "widgets/focus-bay/") — treat as origin-rooted.
    return `${apiBase}/${manifestUrl.replace(/^\/+/, '')}`;
  }

  // --- Theme methods ---
  function emitThemeChanged() {
    requestAnimationFrame(() => {
      document.dispatchEvent(new CustomEvent('theme:changed'));
    });
  }

  function applyVars(vars: ThemeVars) {
    const nextVars = { ...DEFAULT_THEME_VARS, ...vars };
    Object.assign(themeVars, nextVars);
    Object.entries(nextVars).forEach(([key, value]) => {
      document.documentElement.style.setProperty(key, value);
    });
    emitThemeChanged();
  }

  function previewTheme(themeId: string, vars: ThemeVars) {
    if (!previewing.value) {
      savedVars = { ...themeVars };
    }
    previewing.value = true;
    previewingThemeId.value = themeId;
    applyVars(vars);
  }

  function revertTheme() {
    if (savedVars) {
      applyVars(savedVars);
    }
    savedVars = null;
    previewing.value = false;
    previewingThemeId.value = null;
  }

  async function loadActiveTheme(savedId?: string) {
    const request = ++themeRequest;
    themeLoading.value = true;
    try {
      const themeId = savedId ?? (await get<{ themeId: string }>('/marketplace/active-theme')).themeId;
      if (request !== themeRequest) return;
      savedThemeId = themeId;
      const vars = themeId === 'default' ? DEFAULT_THEME_VARS
        : (await listThemePackThemes()).find(t => t.id === themeId)?.vars;
      if (request !== themeRequest) return;
      if (!vars || !Object.keys(vars).length) throw new Error('Missing theme');
      // A new preview may have started while loading the account preference.
      // Update its rollback target without changing what the user is seeing.
      if (previewing.value) savedVars = { ...DEFAULT_THEME_VARS, ...vars };
      else applyVars(vars);
      activeThemeId.value = themeId;
      themeError.value = null;
    } catch {
      if (request === themeRequest) {
        themeError.value = savedThemeId ? '主题已保存，资源暂未载入。仍使用上次生效的样式。'
          : '暂时无法读取已保存的主题。';
      }
    } finally {
      if (request === themeRequest) themeLoading.value = false;
    }
  }

  function retryTheme() {
    return loadActiveTheme(savedThemeId);
  }

  async function saveTheme(themeId: string) {
    const owner = session;
    await post<{ ok: true }>('/marketplace/active-theme', { themeId });
    if (owner !== session) return;
    if (previewingThemeId.value === themeId) revertTheme();
    await loadActiveTheme(themeId);
  }

  async function listThemePackThemes(): Promise<ThemeDefinition[]> {
    const manifest = await get<PluginVersionManifest>('/marketplace/detail/theme-pack/manifest');
    return manifest.themes ?? [];
  }

  // --- Marketplace search/browse ---
  async function search(params: {
    q?: string;
    category?: PluginCategory | 'all';
    sortBy?: 'downloads' | 'newest' | 'updated';
    page?: number;
  } = {}) {
    const request = ++searchRequest;
    loading.value = true;
    error.value = null;
    try {
      const query = new URLSearchParams();
      if (params.q) query.set('q', params.q);
      if (params.category && params.category !== 'all') query.set('category', params.category);
      if (params.sortBy) query.set('sortBy', params.sortBy);
      if (params.page) query.set('page', String(params.page));

      const qs = query.toString();
      const result = await get<MarketplaceSearchResult>(`/marketplace/search${qs ? `?${qs}` : ''}`);
      if (request === searchRequest) searchResult.value = result;
    } catch (e) {
      if (request === searchRequest) error.value = e instanceof Error ? e.message : 'search failed';
    } finally {
      if (request === searchRequest) loading.value = false;
    }
  }

  function clearDetail() {
    detailRequest++;
    detailLoading.value = false;
    detailError.value = null;
    currentDetail.value = null;
    currentVersions.value = [];
    currentManifest.value = null;
  }

  async function loadDetail(pluginId: string) {
    clearDetail();
    const request = detailRequest;
    const path = `/marketplace/detail/${encodeURIComponent(pluginId)}`;
    detailLoading.value = true;
    try {
      const [detail, versions, manifest] = await Promise.all([
        get<PluginRegistryEntry>(path),
        get<PluginVersionEntry[]>(`${path}/versions`),
        get<PluginVersionManifest>(`${path}/manifest`),
      ]);
      if (request !== detailRequest) return;
      if (detail.id !== pluginId || versions.some(version => version.pluginId !== pluginId)) {
        throw new Error('Plugin metadata does not match selection');
      }
      currentDetail.value = detail;
      currentVersions.value = versions;
      currentManifest.value = manifest;
    } catch (e) {
      if (request === detailRequest) detailError.value = e instanceof Error ? e.message : 'load failed';
    } finally {
      if (request === detailRequest) detailLoading.value = false;
    }
  }

  let pendingManifests = false;
  async function loadMyPlugins() {
    const request = ++pluginsRequest;
    pluginsLoading.value = true;
    pluginsError.value = null;
    try {
      const result = await get<UserPluginRecord[]>('/marketplace/my-plugins');
      if (request !== pluginsRequest) return;
      myPlugins.value = result;
      if (pendingManifests) {
        await loadAvailableManifests();
        if (request === pluginsRequest) pendingManifests = false;
      }
    } catch (e) {
      if (request === pluginsRequest) {
        pendingManifests = true;
        pluginsError.value = e instanceof Error ? e.message : 'load failed';
      }
    } finally {
      if (request === pluginsRequest) pluginsLoading.value = false;
    }
  }

  // An individual retry supersedes that widget only. A full refresh replaces
  // the entries, so late responses can no longer affect the active account.
  const manifestAttempts = new WeakMap<object, symbol>();
  async function fetchWidgetManifest(entry: { id: string; widgetUrl?: string }) {
    const attempt = Symbol();
    manifestAttempts.set(entry, attempt);
    try {
      const path = '/marketplace/detail/' + encodeURIComponent(entry.id) + '/manifest';
      const manifest = await get<PluginVersionManifest>(path);
      if (manifestAttempts.get(entry) !== attempt) return;
      entry.widgetUrl = manifest.widgetUrl ? resolveWidgetUrl(entry.id, manifest.widgetUrl) : undefined;
    } catch {
      if (manifestAttempts.get(entry) === attempt) entry.widgetUrl = undefined;
    }
  }

  async function loadAvailableManifests(onlyId?: string) {
    if (onlyId) {
      if (!enabledIds.value.has(onlyId)) return;
      const current = availableManifests.value.find(entry => entry.id === onlyId);
      if (current) return fetchWidgetManifest(current);
    }
    const request = ++manifestRequest;
    const enabled = myPlugins.value.filter(p => p.enabled && p.pluginId !== 'theme-pack');
    if (!enabled.length) { availableManifests.value = []; return; }
    // Current APIs include metadata with subscriptions. Older ones only
    // expose it in the registry. Never fetch a disabled plugin's manifest.
    let registry: MarketplaceSearchResult['plugins'] = [];
    if (enabled.some(p => !p.category)) {
      const legacy = await get<MarketplaceSearchResult>('/marketplace/search?pageSize=50').catch(() => null);
      if (request !== manifestRequest) return;
      registry = legacy?.plugins ?? [];
    }
    const previous = availableManifests.value;
    availableManifests.value = enabled.flatMap(p => {
      const id = p.pluginId;
      const info = registry.find(item => item.id === id);
      const old = previous.find(item => item.id === id);
      const category = p.category ?? info?.category ?? old?.category;
      if (category !== 'widget') return [];
      return [{ id, name: p.name || info?.name || old?.name || id, category, widgetUrl: old?.widgetUrl }];
    });
    await Promise.all(availableManifests.value.map(fetchWidgetManifest));
  }

  async function install(pluginId: string) {
    const owner = session;
    await post('/marketplace/my-plugins/install', { pluginId });
    if (owner !== session) return;
    pendingManifests = true;
    await loadMyPlugins();
  }

  async function changeSubscription(pluginId: string, action: 'uninstall' | 'enable' | 'disable') {
    const owner = session;
    const stopLocal = pluginId === 'fishtime' && action !== 'enable'
      && typeof window !== 'undefined' && Boolean(desktopWidgets()?.fishTime);
    if (pluginId === 'fishtime' && stoppingFish.value) throw new Error('FishTime is stopping');
    try {
      // Stop before removing the only controls for local sampling. Prevent a
      // second start while the subscription change is still in flight.
      if (stopLocal) {
        stoppingFish.value = true;
        await controlFish('stop');
        if (owner !== session) return;
      }
      if (action === 'uninstall') {
        await del(`/marketplace/my-plugins/${pluginId}`);
      } else {
        await post(`/marketplace/my-plugins/${pluginId}/toggle`, { enabled: action === 'enable' });
      }
      if (owner !== session) return;
      if (action === 'enable') pendingManifests = true;
      await loadMyPlugins();
    } finally {
      if (stopLocal && owner === session) stoppingFish.value = false;
    }
  }

  function uninstall(pluginId: string) {
    return changeSubscription(pluginId, 'uninstall');
  }

  function toggle(pluginId: string, enabled: boolean) {
    return changeSubscription(pluginId, enabled ? 'enable' : 'disable');
  }

  async function updateSettings(pluginId: string, settings: Record<string, unknown>) {
    const owner = session;
    await post(`/marketplace/my-plugins/${pluginId}/settings`, { settings });
    if (owner !== session) return;
    await loadMyPlugins();
  }

  function clear() {
    session++;
    themeRequest++;
    savedThemeId = undefined;
    themeError.value = null;
    themeLoading.value = false;
    pendingManifests = false;
    stoppingFish.value = false;
    searchRequest++;
    pluginsRequest++;
    manifestRequest++;
    clearDetail();
    loading.value = false;
    pluginsLoading.value = false;
    pluginsError.value = null;
    activeThemeId.value = 'default';
    previewingThemeId.value = null;
    searchResult.value = { plugins: [], total: 0, page: 1, pageSize: 20 };
    myPlugins.value = [];
    availableManifests.value = [];
    error.value = null;
    savedVars = null;
    previewing.value = false;
    applyVars(DEFAULT_THEME_VARS);
  }

  return {
    // Marketplace browsing
    searchResult,
    detailLoading,
    detailError,
    pluginsLoading,
    pluginsError,
    clearDetail,
    currentDetail,
    currentVersions,
    currentManifest,
    myPlugins,
    loading,
    error,
    installedIds,
    enabledIds,
    isInstalled,
    isEnabled,
    search,
    loadDetail,
    loadMyPlugins,
    loadAvailableManifests,
    install,
    uninstall,
    toggle,
    updateSettings,
    clear,
    // Theme
    themeVars,
    activeThemeId,
    previewingThemeId,
    previewing,
    applyVars,
    previewTheme,
    revertTheme,
    loadActiveTheme,
    themeLoading, themeError, retryTheme,
    saveTheme,
    listThemePackThemes,
    // Widgets
    availableManifests,
    installedWidgets,
  };
});
