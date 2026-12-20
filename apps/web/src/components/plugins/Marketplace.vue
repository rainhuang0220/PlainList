<template>
  <div
    id="marketplace-view"
    ref="dialog"
    class="open"
    :class="{ 'has-selection': selectedId }"
    role="dialog"
    aria-modal="true"
    :aria-label="t('marketplace.title', 'Marketplace')"
    tabindex="-1"
    @keydown.esc.stop="onEscape"
  >
    <div class="mp-sidebar">
      <div class="mp-header">
        <span class="mp-title">{{ t('marketplace.title', 'Marketplace') }}</span>
        <button class="mp-close" :aria-label="t('marketplace.close', '关闭市场')" @click="$emit('close')">×</button>
      </div>

      <input
        v-model="searchQuery"
        class="mp-search"
        :aria-label="t('marketplace.search', 'Search plugins...')"
        :placeholder="t('marketplace.search', 'Search plugins...')"
        autocomplete="off"
        @input="onSearchInput"
      >

      <div class="mp-tabs">
        <button
          v-for="cat in categories"
          :key="cat.key"
          :class="['mp-tab', activeCategory === cat.key ? 'active' : '']"
          @click="onCategoryChange(cat.key)"
        >
          {{ cat.label }}
        </button>
      </div>

      <div class="mp-sort">
        <button
          v-for="s in sortOptions"
          :key="s.key"
          :class="['mp-sort-btn', activeSort === s.key ? 'active' : '']"
          @click="onSortChange(s.key)"
        >
          {{ s.label }}
        </button>
      </div>

      <div ref="list" class="mp-list" :aria-busy="marketplace.loading">
        <div v-if="marketplace.loading" role="status" class="mp-loading">
          <div class="mp-spinner" /> {{ t('marketplace.loading', '正在加载…') }}
        </div>
        <div v-else-if="marketplace.error" role="alert" class="mp-error">
          {{ t('marketplace.search_error', '无法读取插件列表。') }}
          <button class="mp-btn mp-retry" @click="doSearch(requestedPage)">{{ retryText }}</button>
        </div>
        <div v-else-if="!marketplace.searchResult.plugins.length" class="mp-empty">
          {{ t('marketplace.empty', 'No plugins found') }}
        </div>
        <template v-else>
          <button
            type="button"
            v-for="plugin in marketplace.searchResult.plugins"
            :key="plugin.id"
            :class="['mp-item', selectedId === plugin.id ? 'active' : '']"
            @click="onSelectPlugin(plugin.id, $event)"
          >
            <span class="mp-item-row">
              <span class="mp-item-name">{{ plugin.name }}</span>
              <span v-if="marketplace.isInstalled(plugin.id)" class="mp-badge installed">
                {{ t('marketplace.installed', 'Installed') }}
              </span>
              <span v-if="plugin.isOfficial" class="mp-badge official">
                {{ t('marketplace.official', 'Official') }}
              </span>
            </span>
            <span class="mp-item-meta">
              <span>{{ plugin.author }}</span>
              <span>v{{ plugin.latestVersion }}</span>
              <span>{{ plugin.downloadCount }} {{ t('marketplace.downloads', 'installs') }}</span>
            </span>
            <span class="mp-item-desc">{{ plugin.description }}</span>
            <span v-if="plugin.tags.length" class="mp-item-tags">
              <span v-for="tag in plugin.tags.slice(0, 3)" :key="tag" class="mp-tag">{{ tag }}</span>
            </span>
          </button>
        </template>
      </div>

      <div v-if="!marketplace.loading && !marketplace.error && marketplace.searchResult.total > marketplace.searchResult.pageSize" class="mp-pagination">
        <button
          :disabled="marketplace.searchResult.page <= 1"
          class="mp-page-btn"
          @click="changePage(-1)"
        >
          ‹
        </button>
        <span class="mp-page-info">
          {{ marketplace.searchResult.page }} / {{ Math.ceil(marketplace.searchResult.total / marketplace.searchResult.pageSize) }}
        </span>
        <button
          :disabled="marketplace.searchResult.page * marketplace.searchResult.pageSize >= marketplace.searchResult.total"
          class="mp-page-btn"
          @click="changePage(1)"
        >
          ›
        </button>
      </div>
    </div>

    <div ref="detail" class="mp-detail" :aria-busy="marketplace.detailLoading" tabindex="-1">
      <button class="mp-back" type="button" @click="backToList">
        ‹ {{ t('marketplace.back', '返回列表') }}
      </button>
      <div v-if="marketplace.detailLoading" class="mp-loading" role="status">
        <div class="mp-spinner" /> {{ t('marketplace.detail_loading', '正在读取插件详情…') }}
      </div>
      <div v-else-if="marketplace.detailError" class="mp-error mp-detail-error" role="alert">
        {{ t('marketplace.detail_error', '无法读取所选插件详情。') }}
        <button class="mp-btn mp-retry" @click="retryDetail">{{ retryText }}</button>
      </div>
      <div v-else-if="!marketplace.currentDetail || selectedId !== marketplace.currentDetail.id" class="mp-detail-empty">
        {{ t('marketplace.select', 'Select a plugin to view details') }}
      </div>

      <template v-else>
        <div class="mp-detail-header">
          <div class="mp-detail-info">
            <div class="mp-detail-name">{{ marketplace.currentDetail.name }}</div>
            <div class="mp-detail-meta">
              <span>{{ marketplace.currentDetail.author }}</span>
              <span>{{ marketplace.currentDetail.category }}</span>
              <span v-if="marketplace.currentDetail.license">{{ marketplace.currentDetail.license }}</span>
              <span>v{{ marketplace.currentDetail.latestVersion }}</span>
            </div>
          </div>
          <div class="mp-detail-actions">
            <span v-if="marketplace.currentDetail.id === 'theme-pack'">内置主题</span>
            <template v-else-if="marketplace.isInstalled(marketplace.currentDetail.id)">
              <button
                v-if="marketplace.isEnabled(marketplace.currentDetail.id)"
                class="mp-btn"
                :disabled="busy"
                @click="runAction('disable')"
              >
                {{ t('marketplace.disable', 'Disable') }}
              </button>
              <button
                v-else
                class="mp-btn primary"
                :disabled="busy"
                @click="runAction('enable')"
              >
                {{ t('marketplace.enable', 'Enable') }}
              </button>
              <button class="mp-btn danger" :disabled="busy" @click="runAction('uninstall')">
                {{ t('marketplace.uninstall', 'Uninstall') }}
              </button>
            </template>
            <template v-else>
              <button class="mp-btn primary" :disabled="busy" @click="runAction('install')">
                {{ t('marketplace.install', 'Install') }}
              </button>
            </template>
          </div>
        </div>

        <div v-if="marketplace.pluginsError" class="mp-error" role="alert">
          {{ t('marketplace.status_error', '无法确认当前安装状态，请重新读取。') }}
          <button class="mp-btn mp-retry" @click="marketplace.loadMyPlugins()">{{ retryText }}</button>
        </div>
        <div v-else-if="actionPending || marketplace.pluginsLoading" role="status" class="mp-action-pending">
          {{ t('marketplace.working', '正在更新插件状态…') }}
        </div>
        <div v-else-if="failedAction" class="mp-error mp-action-error" role="alert">
          {{ t('marketplace.action_error', '插件操作失败。') }}
          <button class="mp-btn mp-retry" @click="retryAction">{{ retryText }}</button>
        </div>
        <div v-if="marketplace.themeError && selectedId === 'theme-pack'" class="theme-error" role="alert">
          {{ marketplace.themeError }}
          <button type="button" :disabled="marketplace.themeLoading" @click="marketplace.retryTheme()">重试载入主题</button>
        </div>
        <div class="mp-detail-body">
          <div class="mp-section">
            <div class="mp-section-label">{{ t('marketplace.description', 'Description') }}</div>
            <div class="mp-detail-desc">
              {{ marketplace.currentDetail.longDescription || marketplace.currentDetail.description }}
            </div>
          </div>

          <div v-if="marketplace.currentDetail.capabilities.length" class="mp-section">
            <div class="mp-section-label">{{ t('marketplace.capabilities', 'Capabilities') }}</div>
            <div class="mp-caps">
              <span v-for="cap in marketplace.currentDetail.capabilities" :key="cap" class="mp-cap">
                {{ cap }}
              </span>
            </div>
          </div>

          <div v-if="marketplace.currentDetail.tags.length" class="mp-section">
            <div class="mp-section-label">{{ t('marketplace.tags', 'Tags') }}</div>
            <div class="mp-tags-row">
              <span v-for="tag in marketplace.currentDetail.tags" :key="tag" class="mp-tag">{{ tag }}</span>
            </div>
          </div>

          <div v-if="marketplace.currentManifest?.themes" class="mp-section">
            <div class="mp-section-label">{{ t('marketplace.themes', 'Themes') }}</div>
            <p v-if="!themePackInstalled" class="mp-theme-hint">
              {{ t('marketplace.theme_install_hint', 'Install Theme Pack first to preview and apply themes.') }}
            </p>
            <div class="mp-theme-grid">
              <div
                v-for="theme in marketplace.currentManifest.themes"
                :key="theme.id"
                :class="[
                  'mp-swatch',
                  marketplace.activeThemeId === theme.id ? 'is-active' : '',
                  marketplace.previewingThemeId === theme.id ? 'is-previewing' : '',
                ]"
                :title="theme.name"
                @click="onPreviewTheme(theme)"
              >
                <div class="mp-swatch-colors">
                  <span
                    v-for="key in ['--bg', '--surface', '--dark', '--mid', '--muted']"
                    :key="key"
                    :style="{ background: theme.vars[key] }"
                  />
                </div>
                <div class="mp-swatch-name">
                  <span>{{ theme.name }}</span>
                  <span v-if="marketplace.activeThemeId === theme.id" class="mp-swatch-tag">
                    {{ t('marketplace.theme_active', 'Active') }}
                  </span>
                </div>
              </div>
            </div>
            <div v-if="marketplace.previewing" class="mp-theme-actions">
              <button
                class="mp-btn primary"
                :disabled="busy || !themePackInstalled"
                @click="runAction('theme')"
              >
                {{ t('marketplace.theme_apply', 'Apply Theme') }}
              </button>
              <button
                class="mp-btn"
                :disabled="busy"
                @click="marketplace.revertTheme()"
              >
                {{ t('marketplace.theme_revert', 'Revert') }}
              </button>
            </div>
          </div>

          <div v-if="marketplace.currentVersions.length" class="mp-section">
            <div class="mp-section-label">{{ t('marketplace.versions', 'Version History') }}</div>
            <div class="mp-versions">
              <div
                v-for="ver in marketplace.currentVersions.slice(0, 5)"
                :key="ver.version"
                class="mp-version-item"
              >
                <div class="mp-version-row">
                  <span class="mp-version-num">v{{ ver.version }}</span>
                  <span v-if="ver.isLatest" class="mp-badge official">latest</span>
                  <span class="mp-version-date">{{ formatDate(ver.publishedAt) }}</span>
                </div>
                <div v-if="ver.changelog" class="mp-version-log">{{ ver.changelog }}</div>
              </div>
            </div>
          </div>

          <div v-if="marketplace.currentDetail.repoUrl || marketplace.currentDetail.homepageUrl" class="mp-section">
            <div class="mp-section-label">{{ t('marketplace.links', 'Links') }}</div>
            <div class="mp-links">
              <a v-if="marketplace.currentDetail.repoUrl" :href="marketplace.currentDetail.repoUrl" target="_blank" class="mp-link">
                Repository
              </a>
              <a v-if="marketplace.currentDetail.homepageUrl" :href="marketplace.currentDetail.homepageUrl" target="_blank" class="mp-link">
                Homepage
              </a>
            </div>
          </div>

          <div class="mp-section">
            <div class="mp-section-label">{{ t('marketplace.stats', 'Stats') }}</div>
            <div class="mp-stats">
              <div class="mp-stat">
                <span class="mp-stat-value">{{ marketplace.currentDetail.downloadCount }}</span>
                <span class="mp-stat-label">{{ t('marketplace.total_installs', 'Total Installs') }}</span>
              </div>
            </div>
          </div>
        </div>
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import { useDialogLayer } from '@/shared/ui/useDialogLayer';
defineOptions({ name: 'PluginMarketplace' });
import type { PluginCategory, ThemeDefinition } from '@plainlist/shared';
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { useMarketplaceStore } from '@/features/plugins/model/useMarketplaceStore';
import { useI18nStore } from '@/shared/i18n/useI18nStore';

const emit = defineEmits(['close']);

const marketplace = useMarketplaceStore();
const i18n = useI18nStore();

const searchQuery = ref('');
const activeCategory = ref<PluginCategory | 'all'>('all');
const activeSort = ref<'downloads' | 'newest' | 'updated'>('downloads');
const selectedId = ref<string | null>(null);
const dialog = ref<HTMLElement | null>(null);
const detail = ref<HTMLElement | null>(null);
const list = ref<HTMLElement | null>(null);
let listScroll = 0;
let returnFocus: HTMLElement | null = null;
const requestedPage = ref(1);
const retryText = computed(() => t('marketplace.retry', '重试'));

type Action = 'install' | 'uninstall' | 'enable' | 'disable' | 'theme';
const pending = reactive(new Set<string>());
const failed = reactive(new Map<string, Action>());
const actionPending = computed(() => selectedId.value !== null && pending.has(selectedId.value));
const failedAction = computed(() => {
  const action = selectedId.value && failed.get(selectedId.value);
  if (action === 'theme' && !marketplace.previewing) return undefined;
  return action;
});
const busy = computed(() => actionPending.value || marketplace.pluginsLoading || Boolean(marketplace.pluginsError));

const themePackInstalled = computed(() => marketplace.currentDetail?.id === 'theme-pack' || marketplace.isInstalled('theme-pack'));

let searchTimer: ReturnType<typeof setTimeout> | null = null;

function t(key: string, fallback: string) {
  return i18n.t(key, fallback);
}

const categories = computed(() => [
  { key: 'all' as const, label: t('marketplace.cat.all', 'All') },
  { key: 'theme' as const, label: t('marketplace.cat.theme', 'Theme') },
  { key: 'widget' as const, label: t('marketplace.cat.widget', 'Widget') },
  { key: 'language' as const, label: t('marketplace.cat.language', 'Language') },
]);

const sortOptions = computed(() => [
  { key: 'downloads' as const, label: t('marketplace.sort.popular', 'Popular') },
  { key: 'newest' as const, label: t('marketplace.sort.newest', 'Newest') },
  { key: 'updated' as const, label: t('marketplace.sort.updated', 'Updated') },
]);

function doSearch(page = 1) {
  if (searchTimer) clearTimeout(searchTimer);
  requestedPage.value = page;
  if (list.value) list.value.scrollTop = 0;
  void marketplace.search({
    page,
    q: searchQuery.value || undefined,
    category: activeCategory.value,
    sortBy: activeSort.value,
  });
}

function onSearchInput() {
  if (searchTimer) clearTimeout(searchTimer);
  searchTimer = setTimeout(doSearch, 300);
}

function onCategoryChange(cat: PluginCategory | 'all') {
  activeCategory.value = cat;
  doSearch();
}

function onSortChange(sort: 'downloads' | 'newest' | 'updated') {
  activeSort.value = sort;
  doSearch();
}

function onSelectPlugin(id: string, event: MouseEvent) {
  listScroll = list.value?.scrollTop ?? 0;
  returnFocus = event.currentTarget as HTMLElement;
  marketplace.revertTheme();
  selectedId.value = id;
  void marketplace.loadDetail(id);
  void nextTick(() => {
    if (detail.value) detail.value.scrollTop = 0;
    if (window.matchMedia('(max-width: 760px)').matches) detail.value?.focus();
  });
}

function retryDetail() {
  if (selectedId.value) void marketplace.loadDetail(selectedId.value);
}

function backToList() {
  marketplace.revertTheme();
  marketplace.clearDetail();
  selectedId.value = null;
  void nextTick(() => {
    if (list.value) list.value.scrollTop = listScroll;
    returnFocus?.focus({ preventScroll: true });
  });
}

function onEscape() {
  if (selectedId.value && window.matchMedia('(max-width: 760px)').matches) backToList();
  else emit('close');
}

function changePage(delta: number) {
  doSearch(marketplace.searchResult.page + delta);
}

async function runAction(action: Action) {
  const id = selectedId.value;
  if (!id || id !== marketplace.currentDetail?.id || busy.value) return;
  const themeId = marketplace.previewingThemeId;
  if (action === 'theme' && (!themePackInstalled.value || !themeId)) return;
  pending.add(id);
  failed.delete(id);
  try {
    if (action === 'install') await marketplace.install(id);
    else if (action === 'uninstall') await marketplace.uninstall(id);
    else if (action === 'enable' || action === 'disable') await marketplace.toggle(id, action === 'enable');
    else if (themeId) await marketplace.saveTheme(themeId);
  } catch {
    failed.set(id, action);
  } finally {
    pending.delete(id);
  }
}

function retryAction() {
  if (failedAction.value) void runAction(failedAction.value);
}

function onPreviewTheme(theme: ThemeDefinition) {
  if (busy.value || !themePackInstalled.value || selectedId.value !== marketplace.currentDetail?.id) return;
  if (selectedId.value && failed.get(selectedId.value) === 'theme') failed.delete(selectedId.value);
  marketplace.previewTheme(theme.id, theme.vars);
}

function formatDate(dateStr: string): string {
  try {
    return new Date(dateStr).toLocaleDateString();
  } catch {
    return dateStr;
  }
}

onMounted(() => {
  dialog.value?.focus();
  marketplace.clearDetail();
  doSearch();
  void marketplace.loadMyPlugins();
});

onBeforeUnmount(() => {
  if (searchTimer) clearTimeout(searchTimer);
  marketplace.clearDetail();
  marketplace.revertTheme();
});
useDialogLayer(() => true, '#marketplace-view', onEscape);
</script>

<style scoped>
.theme-error button { min-height: 44px; padding: 0 10px; text-decoration: underline; }
#marketplace-view {
  position: fixed;
  inset: 0;
  z-index: 8888;
  display: none;
  background: var(--bg);
}

#marketplace-view.open {
  display: flex;
}

.mp-sidebar {
  width: 320px;
  flex-shrink: 0;
  border-right: 1px solid var(--faint);
  display: flex;
  flex-direction: column;
  background: var(--surface);
}

.mp-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px 20px 14px;
  border-bottom: 1px solid var(--faint);
}

.mp-title {
  font-family: var(--mono);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--dark);
}

.mp-close {
  background: none;
  border: none;
  cursor: pointer;
  font-size: 20px;
  color: var(--muted);
  padding: 0 2px;
}

.mp-close:hover {
  color: var(--dark);
}

.mp-search {
  margin: 10px 14px 0;
  padding: 7px 12px;
  font-size: 12px;
  font-family: var(--font);
  border: 1px solid var(--faint);
  border-radius: var(--r);
  background: var(--bg);
  color: var(--dark);
  outline: none;
}

.mp-search:focus {
  border-color: var(--mid);
}

.mp-tabs {
  display: flex;
  gap: 4px;
  padding: 8px 14px 4px;
}

.mp-tab {
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.04em;
  padding: 3px 8px;
  border-radius: 3px;
  border: 1px solid transparent;
  cursor: pointer;
  background: none;
  color: var(--muted);
}

.mp-tab:hover {
  color: var(--dark);
}

.mp-tab.active {
  border-color: var(--faint);
  color: var(--dark);
  background: var(--faint2);
}

.mp-sort {
  display: flex;
  gap: 2px;
  padding: 4px 14px 8px;
  border-bottom: 1px solid var(--faint2);
}

.mp-sort-btn {
  font-size: 9px;
  font-family: var(--mono);
  letter-spacing: 0.03em;
  padding: 2px 6px;
  border-radius: 2px;
  border: none;
  cursor: pointer;
  background: none;
  color: var(--muted);
}

.mp-sort-btn:hover {
  color: var(--mid);
}

.mp-sort-btn.active {
  color: var(--dark);
  background: var(--faint2);
}

.mp-list {
  overflow-y: auto;
  flex: 1;
}

.mp-item {
  display: block;
  border: 0;
  width: 100%;
  text-align: start;
  background: transparent;
  font-family: inherit;
  overflow-wrap: anywhere;
  padding: 12px 16px;
  cursor: pointer;
  border-bottom: 1px solid var(--faint2);
  transition: background 0.1s;
}

.mp-item:hover,
.mp-item.active {
  background: var(--faint2);
}

.mp-item-row {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 3px;
}

.mp-item-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--dark);
}

.mp-badge {
  font-size: 8px;
  font-family: var(--mono);
  letter-spacing: 0.04em;
  padding: 1px 5px;
  border-radius: 2px;
  text-transform: uppercase;
}

.mp-badge.installed {
  background: var(--dark);
  color: var(--surface);
}

.mp-badge.official {
  background: var(--faint);
  color: var(--mid);
}

.mp-item-meta {
  display: flex;
  gap: 8px;
  font-size: 10px;
  color: var(--muted);
  margin-bottom: 4px;
}

.mp-item-desc {
  font-size: 11px;
  color: var(--mid);
  line-height: 1.4;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.mp-item-tags {
  display: flex;
  gap: 4px;
  margin-top: 6px;
}

.mp-tag {
  font-size: 9px;
  font-family: var(--mono);
  padding: 1px 5px;
  border-radius: 2px;
  background: var(--faint2);
  color: var(--muted);
}

.mp-loading {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 40px;
}

.mp-spinner {
  width: 20px;
  height: 20px;
  border: 2px solid var(--faint);
  border-top-color: var(--mid);
  border-radius: 50%;
  animation: mp-spin 0.7s linear infinite;
}

@keyframes mp-spin {
  to {
    transform: rotate(360deg);
  }
}

.mp-empty {
  padding: 40px 16px;
  text-align: center;
  font-size: 12px;
  color: var(--muted);
}

.mp-pagination {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 10px 14px;
  border-top: 1px solid var(--faint2);
}

.mp-page-btn {
  background: none;
  border: 1px solid var(--faint);
  border-radius: 3px;
  padding: 2px 8px;
  cursor: pointer;
  color: var(--mid);
  font-size: 14px;
}

.mp-page-btn:hover:not(:disabled) {
  border-color: var(--mid);
  color: var(--dark);
}

.mp-page-btn:disabled {
  opacity: 0.3;
  cursor: default;
}

.mp-page-info {
  font-size: 10px;
  font-family: var(--mono);
  color: var(--muted);
}

/* Detail panel */
.mp-detail {
  min-width: 0;
  overflow-wrap: anywhere;
  flex: 1;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
}

.mp-detail-empty {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--muted);
  font-size: 12px;
}

.mp-detail-header {
  gap: 16px;
  flex-wrap: wrap;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  padding: 28px 36px 20px;
  border-bottom: 1px solid var(--faint2);
}

.mp-detail-name {
  font-size: 20px;
  font-weight: 700;
  color: var(--dark);
  margin-bottom: 6px;
}

.mp-detail-meta {
  flex-wrap: wrap;
  display: flex;
  gap: 12px;
  font-size: 11px;
  color: var(--muted);
}

.mp-detail-actions {
  display: flex;
  gap: 8px;
  flex-shrink: 0;
}

.mp-btn {
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.04em;
  padding: 7px 18px;
  border-radius: 4px;
  border: 1px solid var(--faint);
  cursor: pointer;
  background: none;
  color: var(--mid);
  transition: all 0.15s;
}

.mp-btn:hover {
  border-color: var(--mid);
  color: var(--dark);
}

.mp-btn.primary {
  background: var(--dark);
  color: var(--surface);
  border-color: var(--dark);
}

.mp-btn.primary:hover {
  background: var(--mid);
  border-color: var(--mid);
}

.mp-btn.danger {
  color: #c44;
  border-color: #c44;
}

.mp-btn.danger:hover {
  background: #c44;
  color: #fff;
}

.mp-btn:disabled {
  opacity: 0.4;
  cursor: default;
}

.mp-detail-body {
  padding: 24px 36px 40px;
  flex: 1;
}

.mp-section {
  margin-bottom: 24px;
}

.mp-section-label {
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--muted);
  margin-bottom: 10px;
}

.mp-detail-desc {
  font-size: 13px;
  color: var(--mid);
  line-height: 1.7;
  white-space: pre-wrap;
}

.mp-caps {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.mp-cap {
  font-size: 10px;
  font-family: var(--mono);
  padding: 3px 8px;
  border-radius: 3px;
  background: var(--faint2);
  color: var(--mid);
  border: 1px solid var(--faint);
}

.mp-tags-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.mp-theme-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 10px;
}

.mp-swatch {
  border: 2px solid var(--faint);
  border-radius: 6px;
  overflow: hidden;
  cursor: pointer;
  transition: transform 0.12s, border-color 0.12s, box-shadow 0.12s;
  position: relative;
}

.mp-swatch:hover {
  transform: translateY(-1px);
  border-color: var(--mid);
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.08);
}

.mp-swatch.is-active {
  border-color: var(--dark);
  box-shadow: 0 0 0 1px var(--dark) inset;
}

.mp-swatch.is-previewing {
  border-color: var(--mid);
  box-shadow: 0 0 0 1px var(--mid) inset;
}

.mp-swatch-colors {
  display: flex;
  height: 32px;
}

.mp-swatch-colors span {
  flex: 1;
}

.mp-swatch-name {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  padding: 5px 8px;
  font-size: 10px;
  color: var(--mid);
  background: var(--surface);
}

.mp-swatch-tag {
  font-family: var(--mono);
  font-size: 8px;
  letter-spacing: 0.04em;
  padding: 1px 4px;
  border-radius: 2px;
  background: var(--dark);
  color: var(--surface);
  text-transform: uppercase;
}

.mp-theme-hint {
  margin: 0 0 10px;
  font-size: 11px;
  color: var(--muted);
  line-height: 1.5;
}

.mp-theme-actions {
  display: flex;
  gap: 8px;
  margin-top: 12px;
}

.mp-versions {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.mp-version-item {
  padding: 8px 12px;
  border: 1px solid var(--faint2);
  border-radius: 4px;
}

.mp-version-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.mp-version-num {
  font-size: 12px;
  font-weight: 600;
  font-family: var(--mono);
  color: var(--dark);
}

.mp-version-date {
  font-size: 10px;
  color: var(--muted);
  margin-left: auto;
}

.mp-version-log {
  font-size: 11px;
  color: var(--mid);
  margin-top: 4px;
  line-height: 1.5;
}

.mp-links {
  display: flex;
  gap: 12px;
}

.mp-link {
  font-size: 11px;
  color: var(--mid);
  text-decoration: underline;
  text-underline-offset: 2px;
}

.mp-link:hover {
  color: var(--dark);
}

.mp-stats {
  display: flex;
  gap: 24px;
}

.mp-stat {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.mp-stat-value {
  font-size: 18px;
  font-weight: 700;
  font-family: var(--mono);
  color: var(--dark);
}

.mp-stat-label {
  font-size: 10px;
  color: var(--muted);
}

.mp-back { display: none; }
.mp-error, .mp-action-pending {
  padding: 14px 20px;
  color: var(--dark);
  font-size: 13px;
}
.mp-retry { margin-left: 8px; }
.mp-item:focus-visible { outline: 2px solid var(--mid); outline-offset: -2px; }
.mp-list, .mp-detail { overscroll-behavior: contain; }
@media (max-width: 760px) {
  #marketplace-view {
    padding: var(--safe-top, 0px) var(--safe-right, 0px) var(--safe-bottom, 0px) var(--safe-left, 0px);
  }
  .mp-sidebar { width: 100%; border: 0; }
  #marketplace-view.has-selection .mp-sidebar,
  #marketplace-view:not(.has-selection) .mp-detail { display: none; }
  .mp-back {
    display: block;
    position: sticky;
    top: 0;
    z-index: 1;
    width: 100%;
    font-size: 15px;
    padding: 14px 18px;
    background: var(--surface);
    border: 0;
    border-bottom: 1px solid var(--faint);
    color: var(--dark);
    text-align: start;
    cursor: pointer;
  }
  .mp-search { font-size: 16px; }
  .mp-tabs, .mp-sort, .mp-detail-actions, .mp-item-meta { flex-wrap: wrap; }
  .mp-btn, .mp-tab, .mp-sort-btn, .mp-page-btn, .mp-close { min-height: 40px; }
  .mp-btn, .mp-tab, .mp-sort-btn { font-size: 12px; }
  .mp-close { min-width: 40px; }
  .mp-detail-header, .mp-detail-body { padding: 20px; }
  .mp-detail-header { flex-direction: column; }
  .mp-detail-info { max-width: 100%; }
  .mp-detail-actions .mp-btn { font-size: 14px; min-height: 44px; }
}
</style>
