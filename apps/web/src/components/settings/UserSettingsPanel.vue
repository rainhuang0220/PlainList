<template>
  <div class="us-overlay" @click.self="requestClose()">
    <div
      class="us-modal"
      role="dialog" aria-modal="true"
      aria-label="用户设置"
    >
      <aside class="us-side">
        <div class="us-side-head">
          <div class="us-kicker">设置</div>
          <div class="us-username">{{ username }}</div>
        </div>
        <div class="us-side-body">
          <button
            v-for="item in navItems"
            :key="item.id"
            type="button"
            class="us-nav-item"
            :class="{ 'us-nav-active': activeSection === item.id }"
            @click="switchSection(item.id)"
          >
            {{ item.label }}
          </button>
        </div>
        <div class="us-side-foot">
          <button type="button" class="us-close-btn" @click="requestClose()">关闭</button>
        </div>
      </aside>

      <!-- 右侧主区域 -->
      <section class="us-main">
        <header class="us-main-head">
          <h2 class="us-main-title">{{ activeTitle }}</h2>
          <button type="button" class="us-main-x" aria-label="关闭" @click="requestClose()">
            <span aria-hidden="true">×</span>
          </button>
        </header>
        <div
          class="us-main-body"
          :class="{ 'us-main-body--journal': activeSection === 'ai-journal' }"
        >
          <AiSettingsForm ref="aiForm" v-if="activeSection === 'ai'" :key="formKey" />
          <UserProfileSettings v-else-if="activeSection === 'profile'" :key="formKey" />
          <ThemeSettingsPanel v-else-if="activeSection === 'theme'" :key="formKey" />
          <ChatgptLocalSyncPanel v-else-if="activeSection === 'chatgpt-local-sync'" @open-ai-journal="switchSection('ai-journal')" />
          <AiJournalHistoryPanel v-else-if="activeSection === 'ai-journal'" />
          <div v-else class="us-account">
            <div class="us-account-card">
              <div class="us-account-row">
                <span class="us-account-label">{{ t('settings.account_name', '用户名') }}</span>
                <span class="us-account-value">{{ username }}</span>
              </div>
              <div class="us-account-row">
                <span class="us-account-label">{{ t('settings.account_role', '角色') }}</span>
                <span class="us-account-value">
                  {{ isAdmin ? t('settings.role_admin', '管理员') : t('settings.role_user', '普通用户') }}
                </span>
              </div>
            </div>
            <div v-if="reminders.owner" class="us-account-row">
              <span>本机待办提醒（仅未完成的定时任务，退出时取消）</span>
              <button type="button" :disabled="reminders.busy && !reminders.waiting" @click="reminders.toggle">
                {{ reminders.waiting ? '取消开启' : reminders.enabled ? '关闭提醒' : '开启提醒' }}
              </button>
            </div>
            <p v-if="reminders.enabled && isAndroid()" class="us-account-hint">
              安卓系统可能延迟或拦截提醒。若锁屏后收不到提醒，请检查本应用的锁屏通知和后台运行权限。
            </p>
            <p v-if="reminders.message" role="status">{{ reminders.message }}</p>
            <p class="us-account-hint">
              {{ t('settings.account_hint', '更多账户选项（密码修改、语言偏好等）待后续版本。') }}
            </p>
          </div>
        </div>
      </section>
    </div>
  </div>
</template>

<script setup lang="ts">
import { useDialogLayer } from '@/shared/ui/useDialogLayer';
import { computed, ref } from 'vue';
import { isAndroid } from '@/shared/platform';
import { useReminders } from '@/shared/notifications/useReminders';
import { useI18nStore } from '@/shared/i18n/useI18nStore';
import AiSettingsForm from '@/components/settings/AiSettingsForm.vue';
import ThemeSettingsPanel from '@/components/settings/ThemeSettingsPanel.vue';
import UserProfileSettings from '@/components/settings/UserProfileSettings.vue';
import ChatgptLocalSyncPanel from '@/components/settings/ChatgptLocalSyncPanel.vue';
import AiJournalHistoryPanel from '@/components/settings/AiJournalHistoryPanel.vue';

const reminders = useReminders();

type SettingsSection = 'account' | 'ai' | 'profile' | 'theme' | 'chatgpt-local-sync' | 'ai-journal';

const props = defineProps<{
  username: string;
  isAdmin: boolean;
  initialSection?: SettingsSection;
}>();

const emit = defineEmits<{ close: [] }>();

const i18n = useI18nStore();
const activeSection = ref<SettingsSection>(props.initialSection ?? 'ai');
// 切换 tab 时强制重置子组件，避免不同 tab 状态污染
const formKey = ref(0);

function t(key: string, fallback: string) {
  return i18n.t(key, fallback);
}

const navItems = computed(() => [
  { id: 'account' as const, label: t('settings.nav_account', '账户') },
  { id: 'theme' as const, label: t('settings.nav_theme', '主题') },
  { id: 'ai' as const, label: t('settings.nav_ai', 'AI 速记') },
  { id: 'profile' as const, label: t('settings.nav_profile', 'AI 画像') },
  { id: 'chatgpt-local-sync' as const, label: 'ChatGPT 活动记录' },
  { id: 'ai-journal' as const, label: '周度洞察' },
]);

const activeTitle = computed(() => {
  if (activeSection.value === 'account') {
    return t('settings.title_account', '账户');
  }
  if (activeSection.value === 'theme') {
    return t('settings.title_theme', '主题');
  }
  if (activeSection.value === 'profile') {
    return t('profile.title', '用户画像');
  }
  if (activeSection.value === 'chatgpt-local-sync') return 'ChatGPT 活动记录';
  if (activeSection.value === 'ai-journal') return '周度洞察';
  return t('intake.settings_title', '大模型设置');
});

// 切 tab 时子组件重新挂载，避免表单 / 画像状态残留
function switchSection(id: SettingsSection) {
  if (activeSection.value === id || !canLeave()) return;
  activeSection.value = id;
  formKey.value += 1;
}

const aiForm = ref<InstanceType<typeof AiSettingsForm>>();
function canLeave() {
  if (aiForm.value?.saving) return false;
  return !aiForm.value?.dirty || window.confirm(t('settings.discard', '大模型设置尚未保存。确定放弃更改？'));
}
function requestClose() {
  if (canLeave()) emit('close');
}
useDialogLayer(() => true, '.us-modal', requestClose);
</script>

<style scoped>
/* 命名空间全部加 us- 前缀，避免和别的组件冲突 */

/* 遮罩层 */
.us-overlay {
  position: fixed;
  inset: 0;
  z-index: 1200;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: rgba(0, 0, 0, 0.42);
  backdrop-filter: blur(6px);
  overflow: auto;
}

/* 模态框本体：固定 flex 两列 */
.us-modal {
  display: flex;
  flex-direction: row;
  width: 860px;
  max-width: 100%;
  height: 640px;
  max-height: calc(100vh - 48px);
  background: var(--surface);
  border: 1px solid var(--faint);
  box-shadow: 0 28px 80px rgba(0, 0, 0, 0.16);
  overflow: hidden;
}

.us-main-body--journal {
  display: flex;
  flex-direction: column;
}

.us-main-body--journal > * {
  flex: 1 1 auto;
  min-height: 0;
}

/* 左侧导航：固定 220px，永远在左 */
.us-side {
  flex: 0 0 220px;
  display: flex;
  flex-direction: column;
  background: var(--faint2);
  border-right: 1px solid var(--faint);
  min-height: 0;
}

.us-side-head {
  padding: 20px 18px 16px;
  border-bottom: 1px solid var(--faint);
}

.us-kicker {
  font-size: 10px;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--muted);
}

.us-username {
  margin-top: 6px;
  font-family: var(--mono);
  font-size: 14px;
  font-weight: 600;
  color: var(--dark);
  word-break: break-all;
}

/* 中段：导航列表，纵向排列 */
.us-side-body {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 12px 10px;
  overflow-y: auto;
  min-height: 0;
}

.us-nav-item {
  text-align: left;
  padding: 10px 12px;
  border: none;
  background: transparent;
  font-size: 13px;
  color: var(--mid);
  cursor: pointer;
  border-radius: var(--r);
  font-family: inherit;
}

.us-nav-item:hover {
  background: color-mix(in srgb, var(--surface) 70%, transparent);
  color: var(--dark);
}

.us-nav-active {
  background: var(--surface);
  color: var(--dark);
  font-weight: 600;
}

.us-side-foot {
  padding: 12px 14px 16px;
  border-top: 1px solid var(--faint);
}

.us-close-btn {
  width: 100%;
  padding: 8px 10px;
  border: 1px solid var(--faint);
  background: transparent;
  font-size: 11px;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--muted);
  cursor: pointer;
  border-radius: var(--r);
  font-family: inherit;
}

.us-close-btn:hover {
  color: var(--dark);
  border-color: var(--mid);
}

/* 右侧主区域：flex column，body 内部滚动 */
.us-main {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}

.us-main-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex: 0 0 auto;
  padding: 18px 24px 14px;
  border-bottom: 1px solid var(--faint2);
}

.us-main-title {
  margin: 0;
  font-size: 20px;
  font-weight: 600;
  color: var(--dark);
}

.us-main-x {
  width: 32px;
  height: 32px;
  display: grid;
  place-items: center;
  border: none;
  border-radius: 8px;
  background: transparent;
  font-size: 22px;
  line-height: 1;
  color: var(--muted);
  cursor: pointer;
  padding: 0;
}

.us-main-x:hover {
  color: var(--dark);
  background: var(--faint2);
}

.us-main-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  -webkit-overflow-scrolling: touch;
  padding: 18px 24px 24px;
}

/* 账户面板 */
.us-account-card {
  border: 1px solid var(--faint);
  border-radius: var(--r);
  overflow: hidden;
  background: var(--surface);
}

.us-account-row {
  display: flex;
  justify-content: space-between;
  gap: 16px;
  padding: 14px 16px;
  font-size: 14px;
}

.us-account-row + .us-account-row {
  border-top: 1px solid var(--faint2);
}

.us-account-label {
  color: var(--muted);
  font-size: 12px;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}

.us-account-value {
  color: var(--dark);
  font-family: var(--mono);
}

.us-account-hint {
  margin-top: 14px;
  font-size: 13px;
  line-height: 1.5;
  color: var(--muted);
}

@media (max-width: 768px) {
  .us-overlay {
    align-items: stretch;
    justify-content: stretch;
    padding: 0;
  }

  .us-modal {
    flex-direction: column;
    width: 100%;
    max-width: none;
    height: 100%;
    max-height: 100dvh;
    max-height: 100svh;
    border: 0;
    box-shadow: none;
  }

  .us-side {
    flex: 0 0 auto;
    border-right: none;
    border-bottom: 1px solid var(--faint);
    padding-top: env(safe-area-inset-top, 0px);
    background: var(--surface);
  }

  .us-side-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 12px;
    padding: 12px 14px 10px;
    border-bottom: none;
  }

  .us-username {
    margin-top: 0;
    font-size: 13px;
  }

  .us-side-body {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 0;
    padding: 0;
    overflow: hidden;
    border-top: 1px solid var(--faint);
  }

  .us-nav-item {
    flex: none;
    width: 100%;
    min-width: 0;
    margin: 0;
    padding: 12px 4px;
    border: 0;
    border-radius: 0;
    background: transparent;
    text-align: center;
    font-size: 12px;
    letter-spacing: 0.01em;
    text-transform: uppercase;
    color: var(--muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .us-nav-item + .us-nav-item {
    border-left: 1px solid var(--faint);
  }

  .us-nav-item:hover {
    background: transparent;
    color: var(--dark);
  }

  .us-nav-active {
    background: var(--dark);
    color: var(--bg);
    font-weight: 600;
    border-radius: 0;
  }

  .us-side-foot {
    display: none;
  }

  .us-main {
    flex: 1 1 auto;
    min-height: 0;
  }

  .us-main-head {
    padding: 12px 14px;
  }

  .us-main-title {
    font-size: 16px;
  }

  .us-main-body {
    padding: 12px 14px calc(18px + env(safe-area-inset-bottom, 0px));
  }

  .us-account-row {
    flex-direction: column;
    align-items: flex-start;
    gap: 6px;
  }
}
@media (max-width: 760px), (pointer: coarse) {
  .us-overlay { bottom: var(--pl-keyboard-inset); padding-inline: var(--safe-left) var(--safe-right); }
  .us-modal { max-height: calc(var(--pl-vh) - var(--pl-keyboard-inset)); }
  .us-nav-item, .us-main-x, .us-account-row button { min-height: 44px; }
  .us-main-x { min-width: 44px; }
  .us-account-row button {
    background: var(--surface); color: var(--dark); border: 1px solid var(--faint);
    border-radius: 8px; font-size: 14px; padding: 0 16px;
  }
  .us-main-body { overscroll-behavior: contain; }
  .us-main { padding: 0; }
  .us-username { text-overflow: ellipsis; overflow: hidden; white-space: nowrap; }
  .pl-editing .us-side-head { display: none; }
  .pl-editing .us-side-body { display: flex; overflow-x: auto; }
  .pl-editing .us-nav-item { width: auto; padding: 8px 12px; }
  .pl-editing .us-main-head { padding-block: 0; }
}
</style>
