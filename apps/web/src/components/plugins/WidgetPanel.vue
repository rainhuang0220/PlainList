<template>
  <div class="wp-overlay" @click.self="$emit('close')">
    <div class="wp-panel" role="dialog" aria-modal="true" :aria-label="title">
      <div class="wp-header">
        <span class="wp-title">{{ title }}</span>
        <button class="wp-close" aria-label="关闭插件" @click="$emit('close')">×</button>
      </div>
      <div v-if="localFish" class="wp-fish">
        <p v-if="desktop?.platform !== 'darwin'">本机应用计时目前仅支持 macOS。</p>
        <template v-else>
          <p>账号「{{ auth.currentUser }}」 · {{ fishState === 'running' ? '计时中' : fishState === 'paused' ? '已暂停' : '未开启' }}</p>
          <p>每 3 秒采样前台应用名称，按天保存在本机。关闭面板后继续计时，退出账号或应用时停止。</p>
          <button v-if="fishState === 'off'" :disabled="busy" @click="fish('start')">开启本机计时</button>
          <template v-else>
            <button :disabled="busy" @click="fish(fishState === 'running' ? 'pause' : 'resume')">
              {{ fishState === 'running' ? '暂停计时' : '继续计时' }}
            </button>
            <button :disabled="busy" @click="fish('stop')">停止计时</button>
          </template>
          <button :disabled="busy" @click="fish('clear')">清除此账号的本机记录与设置</button>
          <p v-if="fishError" role="alert">{{ fishError }}</p>
        </template>
      </div>
      <div v-if="error" class="wp-error" role="alert">
        <p>{{ error }}</p>
        <button type="button" @click="retry">重新连接</button>
      </div>
      <div v-else-if="loading" class="wp-loading">
        <div class="wp-spinner"></div>
      </div>
      <iframe
        v-if="ready"
        v-show="!loading"
        :title="title"
        :src="frameUrl"
        class="wp-frame"
        sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads"
        :allow="permissionPolicy"
        referrerpolicy="no-referrer-when-downgrade"
        @load="loading = false"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { useDialogLayer } from '@/shared/ui/useDialogLayer';
import { computed, ref, watch } from 'vue';
import { useAuthStore } from '@/features/auth/model/useAuthStore';
import { controlFish, desktopWidgets, type FishAction } from '@/features/plugins/model/fishTime';
import { checkWidget } from '@/features/plugins/model/widgetHealth';

import { focusFrameUrl } from '@/features/plugins/model/focusScope';

const frameUrl = ref('');
const props = defineProps<{ title: string; src?: string; pluginId: string }>();
const emit = defineEmits(['close', 'refresh']);
const loading = ref(true);
const ready = ref(false);
const error = ref('');
const attempt = ref(0);

const permissionPolicy = computed(() => props.pluginId === 'focus-bay'
  ? "camera 'src'; microphone 'none'" : "camera 'none'; microphone 'none'");
const auth = useAuthStore();
const desktop = desktopWidgets();
const localFish = computed(() => props.pluginId === 'fishtime' && Boolean(desktop));
const fishState = ref('off');
const busy = ref(false);
const fishError = ref('');

async function fish(action: FishAction) {
  if (busy.value) return;
  if (action === 'clear' && !window.confirm('停止计时并永久清除此账号在本机的 FishTime 记录、白名单和设置？旧版未绑定账号的文件将保留。')) return;
  busy.value = true;
  fishError.value = '';
  try {
    fishState.value = await controlFish(action);
  } catch {
    fishError.value = '无法更新本机计时，请检查登录状态、设备存储及 18765 端口后重试。';
  } finally {
    busy.value = false;
  }
}

watch(localFish, active => {
  if (active && desktop?.platform === 'darwin') void fish('status');
}, { immediate: true });

function retry() {
  if (!props.src) emit('refresh');
  attempt.value++;
}

const showFrame = computed(() => !localFish.value || fishState.value !== 'off');
watch([() => props.src, attempt, showFrame, () => props.pluginId], async ([src], _, cleanup) => {
  ready.value = false;
  loading.value = true;
  error.value = '';
  if (!showFrame.value) {
    loading.value = false;
    return;
  }
  if (!src) {
    error.value = '插件地址暂不可用，请尝试重新获取配置。';
    return;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  let closed = false;
  let granted = false;
  cleanup(() => {
    closed = true;
    controller.abort();
    if (granted) void desktop?.setFocusOrigin?.(null).catch(() => {});
  });
  try {
    await checkWidget(props.pluginId, src, controller.signal);
    const url = props.pluginId === 'focus-bay' ? await focusFrameUrl(src, auth.userId) : src;
    if (closed) return;
    frameUrl.value = url;
    if (!closed && props.pluginId === 'focus-bay' && desktop?.setFocusOrigin) {
      granted = true;
      await desktop.setFocusOrigin(new URL(src).origin);
    }
    if (!closed) ready.value = true;
  } catch (cause) {
    if (!closed) error.value = cause instanceof Error ? cause.message : '插件服务暂不可用。';
  } finally {
    clearTimeout(timer);
  }
}, { immediate: true });
useDialogLayer(() => true, '.wp-panel', () => emit('close'));
</script>

<style scoped>
.wp-fish { padding: 12px 18px; font-size: 13px; line-height: 1.6; }
.wp-fish button { margin: 6px 8px 0 0; padding: 6px 10px; border-radius: 6px; cursor: pointer; }
.wp-fish [role=alert] { color: #ad3320; }
.wp-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.45);
  z-index: 200;
  display: flex;
  align-items: center;
  justify-content: center;
}

.wp-panel {
  background: var(--surface);
  border-radius: 12px;
  width: 960px;
  max-width: 95vw;
  height: 82vh;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  box-shadow: 0 8px 40px rgba(0, 0, 0, 0.25);
}

.wp-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 18px;
  border-bottom: 1px solid var(--faint);
  flex-shrink: 0;
}

.wp-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--dark);
  letter-spacing: 0.02em;
}

.wp-close {
  background: none;
  border: none;
  font-size: 20px;
  line-height: 1;
  cursor: pointer;
  color: var(--mid);
  padding: 0 2px;
}

.wp-close:hover {
  color: var(--dark);
}

.wp-error { margin: auto; padding: 24px; text-align: center; }
.wp-error button { cursor: pointer; padding: 8px 16px; }

.wp-loading {
  display: flex;
  align-items: center;
  justify-content: center;
  flex: 1;
}

.wp-spinner {
  width: 24px;
  height: 24px;
  border: 2px solid var(--faint);
  border-top-color: var(--mid);
  border-radius: 50%;
  animation: wp-spin 0.7s linear infinite;
}

@keyframes wp-spin {
  to { transform: rotate(360deg); }
}

.wp-frame {
  flex: 1;
  border: none;
  width: 100%;
}
</style>
