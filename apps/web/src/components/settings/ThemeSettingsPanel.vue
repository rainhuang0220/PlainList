<template>
  <div class="theme-settings">
    <div v-if="marketplace.themeError" class="theme-error" role="alert">
      {{ marketplace.themeError }}
      <button type="button" :disabled="marketplace.themeLoading" @click="marketplace.retryTheme()">重试载入主题</button>
    </div>
    <p class="theme-hint">点击预览主题，确认应用后保存。</p>
    <div v-if="loading" class="theme-loading">{{ t('settings.theme_loading', '加载主题…') }}</div>
    <div v-else class="theme-grid">
      <button
        v-for="theme in themes"
        :key="theme.id"
        type="button"
        class="theme-card"
        :class="{ active: (marketplace.previewingThemeId ?? marketplace.activeThemeId) === theme.id }"
        :disabled="saving"
        @click="onSelect(theme.id)"
      >
        <div class="theme-swatches">
          <span
            v-for="key in swatchKeys"
            :key="key"
            class="swatch"
            :style="{ background: theme.vars[key] }"
          />
        </div>
        <div class="theme-name">{{ theme.name }}</div>
      </button>
    </div>
    <div v-if="marketplace.previewing" class="preview-actions">
      <button type="button" :disabled="saving" @click="apply">应用主题</button>
      <button type="button" :disabled="saving" @click="marketplace.revertTheme()">丢弃预览</button>
    </div>
    <p v-if="error" role="alert" class="theme-error">{{ error }}</p>
  </div>
</template>

<script setup lang="ts">
import type { ThemeDefinition } from '@plainlist/shared';
import { onMounted, onUnmounted, ref } from 'vue';
import { useMarketplaceStore } from '@/features/plugins/model/useMarketplaceStore';
import { useI18nStore } from '@/shared/i18n/useI18nStore';

const marketplace = useMarketplaceStore();
const i18n = useI18nStore();
const themes = ref<ThemeDefinition[]>([]);
const loading = ref(true);
const error = ref('');
const swatchKeys = ['--bg', '--surface', '--dark', '--mid', '--muted'] as const;

function t(key: string, fallback: string) {
  return i18n.t(key, fallback);
}

const saving = ref(false);
function onSelect(themeId: string) {
  const theme = themes.value.find(entry => entry.id === themeId);
  if (theme) marketplace.previewTheme(theme.id, theme.vars);
}

onUnmounted(() => marketplace.revertTheme());

async function apply() {
  const themeId = marketplace.previewingThemeId;
  if (!themeId || saving.value) return;
  saving.value = true;
  error.value = '';
  try {
    await marketplace.saveTheme(themeId);
  } catch (e) {
    error.value = e instanceof Error ? e.message : '无法保存，请重试';
  } finally { saving.value = false; }
}

onMounted(async () => {
  loading.value = true;
  try {
    themes.value = await marketplace.listThemePackThemes();
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'load failed';
  } finally {
    loading.value = false;
  }
});
</script>

<style scoped>
.theme-error button { min-height: 44px; padding: 0 10px; text-decoration: underline; }
.preview-actions { display: flex; gap: 12px; margin-top: 12px; }
.preview-actions button { min-height: 44px; border-radius: 6px; padding: 8px 12px; cursor: pointer; }
.theme-hint { font-size: 13px; color: var(--muted, #5a5a60); margin: 0 0 16px; }
.theme-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: 12px; }
.theme-card {
  border: 1px solid rgba(28,28,32,0.12);
  background: var(--surface, #fff);
  border-radius: 12px;
  padding: 12px;
  text-align: left;
  cursor: pointer;
}
.theme-card.active { outline: 2px solid var(--dark, #1c1c20); }
.theme-swatches { display: flex; gap: 4px; margin-bottom: 8px; }
.swatch { width: 16px; height: 16px; border-radius: 4px; border: 1px solid rgba(0,0,0,0.08); }
.theme-name { font-size: 13px; font-weight: 500; }
.theme-error { color: #b42318; font-size: 13px; }
.theme-loading { font-size: 13px; color: var(--muted, #5a5a60); }
</style>
