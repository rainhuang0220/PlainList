<template>
  <form class="ai-settings-form" @submit.prevent="save">
    <div class="settings-note">
      {{ t('intake.settings_subtitle', '快速填充只修改草稿，保存后生效。更换协议或接口地址时，请重新输入个人 API Key。') }}
    </div>

    <div v-if="loading" class="settings-status">{{ t('app.loader', '加载中…') }}</div>
    <fieldset v-else class="settings-fields" :disabled="saving || testing">
      <div class="settings-effective">
        {{ t('intake.settings_effective', '当前生效') }}：
        <strong>{{ effectiveLabel }}</strong>
      </div>

      <div class="settings-runtime">
        <div>
          <span>周进展回顾</span>
          <strong>{{ weeklyRuntimeLabel }}</strong>
        </div>
        <div>
          <span>最近一次活动日志</span>
          <strong>{{ lastMethod }}</strong>
        </div>
      </div>

      <div class="settings-presets">
        <span class="settings-presets-label">{{ t('intake.settings_presets', '快速填充') }}</span>
        <button type="button" class="settings-preset-btn" @click="applyQwenPreset">
          {{ t('intake.settings_presets_qwen', '通义千问 qwen3.7-plus') }}
        </button>
        <button v-if="view?.serverPreset" type="button" class="settings-preset-btn" @click="applyServerDefault">
          {{ t('intake.settings_server_preset', '服务端预设') }}
        </button>
      </div>

      <p class="settings-effective-sub" v-if="view">
        {{ t('intake.settings_intake_effective', '速记实际使用') }}：<strong>{{ view.effectiveIntakeModel }}</strong>
      </p>

      <p class="settings-provider-hint">{{ providerHint }}</p>

      <label class="settings-field">
        <span>{{ t('intake.settings_provider', '协议') }}</span>
        <select v-model="form.provider">
          <option value="openai">OpenAI 兼容（DashScope / SiliconFlow / DeepSeek / OpenRouter …）</option>
          <option value="anthropic">Anthropic 兼容（Claude …）</option>
        </select>
      </label>

      <label class="settings-field">
        <span>{{ t('intake.settings_base_url', '接口地址') }}</span>
        <input v-model="form.baseUrl" type="url" required placeholder="https://dashscope.aliyuncs.com/compatible-mode/v1" />
      </label>

      <label class="settings-field">
        <span>{{ t('intake.settings_model', '深度模型') }}</span>
        <input v-model="form.model" type="text" required placeholder="qwen3.7-plus" />
        <small class="settings-hint">复盘、深度推理等场景；速记可单独指定更快模型。</small>
      </label>

      <label class="settings-field">
        <span>{{ t('intake.settings_intake_model', '速记模型') }}</span>
        <input
          v-model="form.intakeModel"
          type="text"
          :placeholder="form.model"
        />
        <small class="settings-hint">
          {{ t('intake.settings_intake_model_hint', '留空则与深度模型相同。速记建议填更快模型（如 qwen3.7-plus）。') }}
        </small>
      </label>

      <label class="settings-field">
        <span>{{ t('intake.settings_api_key', 'API Key') }}</span>
        <input
          v-model="form.apiKey"
          type="password"
          autocomplete="off"
          :placeholder="apiKeyPlaceholder"
        />
        <small v-if="useServerDefault && !form.apiKey" class="settings-hint">
          {{ t('intake.settings_preset_draft', '保存后将使用服务端预设，替换个人配置。') }}
        </small>
        <small v-else-if="canKeepKey && view?.apiKeyPreview" class="settings-hint">
          {{ t('intake.settings_saved_key', '已保存') }}: {{ view.apiKeyPreview }}
        </small>
      </label>

      <label class="settings-field">
        <span>{{ t('intake.settings_timeout', '超时 (ms)') }}</span>
        <input v-model.number="form.timeoutMs" type="number" min="3000" max="300000" step="1000" />
      </label>

      <label v-if="form.provider === 'anthropic'" class="settings-field">
        <span>Anthropic-Version</span>
        <input v-model="form.anthropicVersion" type="text" placeholder="2023-06-01" />
      </label>

      <p v-if="error" class="settings-error">{{ error }}</p>
      <p v-if="testMessage" :class="testOk ? 'settings-ok' : 'settings-error'">{{ testMessage }}</p>
      <p v-if="saved" class="settings-ok">{{ t('intake.settings_saved', '已保存') }}</p>

      <div class="settings-actions">
        <button type="button" class="settings-btn-secondary" @click="runConnectionTest('intake')" :disabled="testing || saving">
          {{ testing ? t('intake.settings_testing', '测试中…') : t('intake.settings_test_intake', '测试速记模型') }}
        </button>
        <button type="button" class="settings-btn-secondary" @click="runConnectionTest('deep')" :disabled="testing || saving">
          {{ t('intake.settings_test_deep', '测试深度模型') }}
        </button>
        <button type="button" class="settings-btn-secondary" @click="resetToServer">
          {{ t('intake.settings_clear', '清除个人配置') }}
        </button>
        <button type="submit" class="settings-btn-primary" :disabled="saving">
          {{ saving ? t('intake.settings_saving', '保存中…') : t('plan.add_save', '保存') }}
        </button>
      </div>
    </fieldset>
  </form>
</template>

<script setup lang="ts">
import type { AiConnectionTestResult, AiProvider, AiUserSettings, AiUserSettingsView } from '@plainlist/shared';
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { processingLabel } from '@/features/chatgpt-activity/processingLabel';
import type { ChatgptActivityConnectionView } from '@plainlist/shared';
import { formatWeeklyRuntimeLabel } from '@/features/ai-settings/formatWeeklyRuntime';
import { useApi } from '@/shared/api/useApi';
import { useI18nStore } from '@/shared/i18n/useI18nStore';

const i18n = useI18nStore();
const { del, get, post, put } = useApi();

const lastMethod = ref(processingLabel());
const loading = ref(true);
const saving = ref(false);
const testing = ref(false);
const useServerDefault = ref(false);
const saved = ref(false);
const error = ref('');
const testMessage = ref('');
const testOk = ref(false);
const view = ref<AiUserSettingsView | null>(null);
let loadController: AbortController | null = null;
let mounted = true;

const form = reactive({
  provider: 'openai' as AiProvider,
  baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
  model: 'qwen3.7-plus',
  intakeModel: '',
  apiKey: '',
  timeoutMs: 30000,
  anthropicVersion: '2023-06-01',
});

// Never keep an extra copy of a typed API key.
const baseline = ref({ ...form });
const dirty = computed(() => useServerDefault.value ||
  (Object.keys(form) as Array<keyof typeof form>).some(key => form[key] !== baseline.value[key]));
defineExpose({ dirty, saving });

function t(key: string, fallback: string, params?: Record<string, string | number>) {
  return i18n.t(key, fallback, params);
}

const effectiveLabel = computed(() => {
  const source = view.value?.effectiveSource ?? 'none';
  if (source === 'user') return t('intake.settings_source_user', '你的个人 Key');
  if (source === 'server') return t('intake.settings_source_server', '服务端默认配置');
  return t('intake.settings_source_none', '未配置');
});

const weeklyRuntimeLabel = computed(() => formatWeeklyRuntimeLabel(view.value));

const canKeepKey = computed(() => {
  const current = view.value;
  return current?.apiKeyConfigured && current.provider === form.provider
    && current.baseUrl.replace(/\/+$/, '') === form.baseUrl.replace(/\/+$/, '');
});

const apiKeyPlaceholder = computed(() => {
  if (useServerDefault.value || (canKeepKey.value && view.value?.effectiveSource === 'server')) {
    return t('intake.settings_key_server', '留空则使用服务端配置');
  }
  if (canKeepKey.value) {
    return t('intake.settings_key_keep', '留空则保持已保存的 Key');
  }
  return 'sk-...';
});

const providerHint = computed(() => {
  if (form.provider === 'anthropic') {
    return 'Anthropic 兼容：Base URL 填官方/兼容网关地址，模型按网关支持的 Claude 系列填写。';
  }
  return '通义千问 qwen3.7-plus（推荐）：Base URL 填 https://dashscope.aliyuncs.com/compatible-mode/v1 ，模型 qwen3.7-plus。DashScope 兼容 OpenAI 协议，可直接使用 OpenAI SDK。';
});

watch([() => form.provider, () => form.baseUrl], () => {
  form.apiKey = '';
  useServerDefault.value = false;
}, { flush: 'sync' });

function clearFeedback() {
  saved.value = false;
  error.value = '';
  testMessage.value = '';
}

watch(form, clearFeedback, { flush: 'sync' });

function applyQwenPreset() {
  clearFeedback();
  form.provider = 'openai';
  form.baseUrl = 'https://dashscope.aliyuncs.com/compatible-mode/v1';
  form.model = 'qwen3.7-plus';
  form.intakeModel = 'qwen3.7-plus';
  form.timeoutMs = 60000;
}

function applyServerDefault() {
  const preset = view.value?.serverPreset;
  if (!preset) return;
  clearFeedback();
  fillDraft(preset);
  useServerDefault.value = true;
}

function applyView(next: AiUserSettingsView) {
  view.value = next;
  fillDraft(next);
  baseline.value = { ...form };
  useServerDefault.value = false;
}

function fillDraft(next: Omit<AiUserSettings, 'apiKey'>) {
  form.provider = next.provider;
  form.baseUrl = next.baseUrl;
  form.model = next.model;
  form.intakeModel = next.intakeModel ?? '';
  form.timeoutMs = next.timeoutMs;
  form.anthropicVersion = next.anthropicVersion ?? '2023-06-01';
  form.apiKey = '';
}

async function load() {
  loadController?.abort();
  loadController = new AbortController();
  const signal = loadController.signal;

  loading.value = true;
  error.value = '';
  try {
    applyView(await get<AiUserSettingsView>('/ai-intake/settings', signal));
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return;
    }
    error.value = err instanceof Error ? err.message : 'load failed';
  } finally {
    if (mounted && !signal.aborted) {
      loading.value = false;
    }
  }
}

function settingsPayload(testTarget: 'deep' | 'intake' = 'deep') {
  return {
    provider: form.provider,
    baseUrl: form.baseUrl,
    model: form.model,
    intakeModel: form.intakeModel,
    apiKey: form.apiKey,
    useServerDefault: useServerDefault.value && !form.apiKey.trim(),
    timeoutMs: form.timeoutMs,
    anthropicVersion: form.provider === 'anthropic' ? form.anthropicVersion : undefined,
    testTarget,
  };
}

async function runConnectionTest(testTarget: 'deep' | 'intake' = 'deep') {
  testing.value = true;
  clearFeedback();
  testOk.value = false;

  try {
    const result = await post<AiConnectionTestResult>('/ai-intake/settings/test', settingsPayload(testTarget));
    testOk.value = true;
    testMessage.value = t(
      'intake.settings_test_ok',
      '连通成功：{model} · {latency}ms · 来源 {source}',
      {
        model: result.model,
        latency: String(result.latencyMs),
        source: result.source === 'user'
          ? t('intake.settings_source_user', '你的个人 Key')
          : t('intake.settings_source_server', '服务端默认配置'),
      },
    );
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return;
    }
    testOk.value = false;
    testMessage.value = err instanceof Error ? err.message : t('intake.settings_test_fail', '连通失败');
  } finally {
    testing.value = false;
  }
}

async function save() {
  saving.value = true;
  clearFeedback();
  try {
    applyView(await put<AiUserSettingsView>('/ai-intake/settings', settingsPayload()));
    saved.value = true;
  } catch (err) {
    error.value = err instanceof Error ? err.message : 'save failed';
  } finally {
    saving.value = false;
  }
}

async function resetToServer() {
  saving.value = true;
  clearFeedback();
  try {
    applyView(await del<AiUserSettingsView>('/ai-intake/settings'));
    saved.value = true;
  } catch (err) {
    error.value = err instanceof Error ? err.message : 'clear failed';
  } finally {
    saving.value = false;
  }
}

onMounted(() => {
  mounted = true;
  void load();
  void get<ChatgptActivityConnectionView>('/chatgpt-activity/connection', loadController?.signal)
    .then(value => { if (mounted) lastMethod.value = processingLabel(value.lastActivityMethod); })
    .catch(() => {});
});

onUnmounted(() => {
  mounted = false;
  loadController?.abort();
});
</script>

<style scoped>
.ai-settings-form {
  max-width: 520px;
  width: 100%;
  min-width: 0;
}

.settings-fields {
  min-width: 0;
  padding: 0;
  border: 0;
  margin: 0;
}

.settings-note {
  margin-bottom: 20px;
  font-size: 13px;
  line-height: 1.6;
  color: var(--mid);
}

.settings-presets {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-bottom: 12px;
}

.settings-presets-label {
  font-size: 11px;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--muted);
}

.settings-preset-btn {
  border: 1px solid var(--faint);
  background: var(--faint2);
  padding: 6px 10px;
  font-size: 12px;
  cursor: pointer;
  border-radius: var(--r);
}

.settings-provider-hint {
  margin: 0 0 16px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--muted);
}

.settings-status {
  font-size: 13px;
  color: var(--muted);
}

.settings-effective {
  margin-bottom: 18px;
  padding: 10px 12px;
  background: var(--faint2);
  font-size: 13px;
}

.settings-runtime {
  display: grid;
  gap: 8px;
  margin: -8px 0 18px;
  padding: 10px 12px;
  border: 1px solid var(--faint);
  border-radius: 10px;
  font-size: 12px;
}

.settings-runtime div {
  display: flex;
  justify-content: space-between;
  gap: 12px;
}

.settings-runtime span {
  color: var(--muted);
}

.settings-runtime strong {
  font-weight: 600;
  color: var(--dark);
  text-align: right;
}

.settings-effective-sub {
  margin: -8px 0 16px;
  font-size: 12px;
  color: var(--muted);
}

.settings-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-bottom: 14px;
  font-size: 12px;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--muted);
}

.settings-field input,
.settings-field select {
  padding: 10px 12px;
  border: 1px solid var(--faint);
  background: var(--bg);
  color: var(--dark);
  font: inherit;
  font-size: 14px;
  letter-spacing: normal;
  text-transform: none;
  border-radius: var(--r);
}

.settings-hint {
  font-size: 12px;
  letter-spacing: normal;
  text-transform: none;
  color: var(--muted);
}

.settings-error {
  color: #b42318;
  font-size: 13px;
}

.settings-ok {
  color: #067647;
  font-size: 13px;
}

.settings-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  justify-content: flex-end;
  margin-top: 20px;
  padding-top: 16px;
  border-top: 1px solid var(--faint2);
}

.settings-actions .settings-btn-secondary:first-child {
  margin-right: auto;
}

.settings-btn-primary,
.settings-btn-secondary {
  border: 1px solid var(--faint);
  padding: 8px 14px;
  font-size: 12px;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  cursor: pointer;
  border-radius: var(--r);
}

.settings-btn-primary {
  background: var(--dark);
  color: var(--surface);
  border-color: var(--dark);
}

.settings-btn-secondary {
  background: transparent;
  color: var(--mid);
}

@media (max-width: 768px) {
  .ai-settings-form {
    max-width: none;
  }

  .settings-actions {
    flex-direction: column;
    align-items: stretch;
  }

  .settings-actions .settings-btn-secondary:first-child {
    margin-right: 0;
  }

  .settings-btn-primary,
  .settings-btn-secondary {
    width: 100%;
    min-height: 44px;
  }

  .settings-preset-btn {
    width: 100%;
  }
}
</style>
