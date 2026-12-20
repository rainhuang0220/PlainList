<template>
  <div id="app-root" :class="{ 'dashboard-ready': dashboardReady }">
    <dialog ref="logoutDialog" class="logout-dialog" @cancel.prevent>
      <span role="status">正在保存并退出…</span>
    </dialog>
    <div v-if="auth.token && !auth.isLoggedIn && !signingOut" class="session-state">
      <div v-if="restoreError" class="restore-error" role="alert">
        <p>暂时无法验证登录状态，登录凭据已保留。</p>
        <button @click="restoreLogin">重试连接</button>
        <button @click="logout">退出此账号</button>
      </div>
      <span v-else role="status">正在恢复登录…</span>
    </div>
    <template v-else-if="!auth.isLoggedIn && !signingOut">
      <p v-if="notice" class="auth-notice" role="status">{{ notice }}</p>
      <component
        :is="authMode === 'terminal' ? AuthTerminal : AuthGraphic"
        @graphic="authMode = 'graphic'"
        @terminal="authMode = 'terminal'"
      >
        <a class="auth-download" :href="downloadHref" @click.stop>下载 PlainList</a>
      </component>
    </template>
    <template v-else-if="auth.isLoggedIn">
      <ChatgptActivitySyncAgent v-if="!signingOut" />
      <Transition name="loader-fade">
        <div v-if="isDashboardLoading" class="app-loader">
          <div class="app-loader-panel">
            <div class="app-loader-label">PL/ SYNC</div>
            <div class="app-loader-track">
              <div class="app-loader-fill"></div>
            </div>
            <div class="app-loader-text">{{ loaderText }}</div>
          </div>
        </div>
      </Transition>

      <nav class="app-nav" aria-label="时间视图">
        <div class="nav-logo">PL/</div>
        <div class="nav-links">
          <a
            v-for="section in sections"
            :key="section.id"
            :href="`#${section.id}`"
            :class="{ active: activeSection === section.id }"
            :aria-current="activeSection === section.id ? 'location' : undefined"
            @click.prevent="scrollTo(section.id)"
          >
            {{ section.label }}
          </a>
        </div>
        <div class="nav-right">
          <button
            v-for="widget in compact ? [] : installedWidgets"
            :key="widget.id"
            class="nav-widget-btn"
            :title="widget.name"
            @click="activeWidget = widget.id"
          >
            {{ widget.name }}
          </button>
          <button
            v-if="showPluginChrome"
            id="nav-marketplace"
            :title="t('marketplace.title', 'Marketplace')"
            @click="marketplaceOpen = true"
          >
            ⊞
          </button>
          <UserMenu
            :widgets="compact ? installedWidgets : []"
            @widget="activeWidget = $event"
            :username="auth.currentUser ?? ''"
            @open-settings="openUserSettings"
            @logout="logout"
          />
        </div>
      </nav>

      <div v-if="dashboardError" class="dashboard-error" :class="coreLoaded ? 'sync-warning' : 'session-state'" role="alert">
        <p>{{ coreLoaded ? '同步失败，部分数据可能已过期。上次同步 ' + lastSync : '计划或打卡记录暂时无法加载。' }}</p>
        <button @click="loadDashboard()">重试加载</button>
      </div>
      <template v-if="coreLoaded">
        <DashboardSection :loader="ClockSection" @today="scrollTo('s2')" id="s1" class="app-section" style="--section-delay: 0ms" @ready="loaded" />
        <DashboardSection :loader="PlansSection" ref="daySection" id="s2" class="app-section" style="--section-delay: 70ms" @ready="loaded" />
        <template v-for="item in historySections" :key="item.id">
          <DashboardSection :loader="item.view" v-if="mounted.has(item.id)"
                            v-bind="item.id === 's5' ? { active: activeSection === item.id } : {}"
                            :id="item.id" class="app-section" @ready="loaded" />
          <div v-else :id="item.id" data-placeholder="true" class="history-placeholder" aria-hidden="true"></div>
        </template>
      </template>

      <Marketplace v-if="showPluginChrome && marketplaceOpen" @close="marketplaceOpen = false" />
      <UserSettingsPanel
        v-if="userSettingsOpen"
        :username="auth.currentUser ?? ''"
        :is-admin="auth.isAdmin"
        :initial-section="userSettingsSection"
        @close="userSettingsOpen = false"
      />
      <template v-for="widget in installedWidgets" :key="widget.id">
        <WidgetPanel
          v-if="activeWidget === widget.id"
          :plugin-id="widget.id"
          @refresh="marketplace.loadAvailableManifests(widget.id)"
          :title="widget.name"
          :src="widget.widgetUrl"
          @close="activeWidget = null"
        />
      </template>
    </template>
  </div>
</template>

<script setup lang="ts">
import { businessNow, setBusinessZone } from '@/shared/clock/businessTime';
import { getAppDayClock } from '@/shared/clock/localDayClock';
import { useForegroundRefresh } from './foregroundRefresh';
import type { AuthAccount } from '@plainlist/shared';
import { computed, defineAsyncComponent, onMounted, ref, watch, type Component } from 'vue';
import { useAuthStore } from '@/features/auth/model/useAuthStore';
import { useChecksStore } from '@/features/checks/model/useChecksStore';
import { useLocaleStore } from '@/features/locale/model/useLocaleStore';
import { usePlansStore } from '@/features/plans/model/usePlansStore';
import { useMarketplaceStore } from '@/features/plugins/model/useMarketplaceStore';
import { useApi } from '@/shared/api/useApi';
import { useI18nStore } from '@/shared/i18n/useI18nStore';
import { controlFish } from '@/features/plugins/model/fishTime';
import { useReminders } from '@/shared/notifications/useReminders';
import { useDurationChartPrefsStore } from '@/features/duration-stats/useDurationChartPrefsStore';
import { productDownloadHref } from '@/features/download/recommendPlatform';
import { useCompactLayout } from '@/shared/ui/useCompactLayout';
import { useSectionNavigation } from '@/shared/ui/useSectionNavigation';
import DashboardSection from '@/shared/ui/DashboardSection.vue';
import LazyFailure from '@/shared/ui/LazyFailure.vue';
import { isNativePlatform } from '@/shared/platform';
import UserMenu from '@/components/settings/UserMenu.vue';
import AuthTerminal from '@/components/auth/AuthTerminal.vue';
import AuthGraphic from '@/components/auth/AuthGraphic.vue';

function lazy<T extends Component>(loader: () => Promise<{ default: T }>) {
  return defineAsyncComponent<T>({
    loader, errorComponent: LazyFailure,
    delay: 0,
    onError(_, retry, fail, count) { if (count === 1) retry(); else fail(); },
  });
}

const UserSettingsPanel = lazy(() => import('@/components/settings/UserSettingsPanel.vue'));
const Marketplace = lazy(() => import('@/components/plugins/Marketplace.vue'));
const WidgetPanel = lazy(() => import('@/components/plugins/WidgetPanel.vue'));
const CalendarSection = () => import('@/views/sections/CalendarSection.vue');
const ClockSection = () => import('@/views/sections/ClockSection.vue');
const PlansSection = () => import('@/views/sections/PlansSection.vue');
const TrackerSection = () => import('@/views/sections/TrackerSection.vue');
const WeekSection = () => import('@/views/sections/WeekSection.vue');
const ChatgptActivitySyncAgent = lazy(() => import('@/components/chatgpt/ChatgptActivitySyncAgent.vue'));
const historySections = [
  { id: 's3', view: WeekSection },
  { id: 's4', view: TrackerSection },
  { id: 's5', view: CalendarSection },
];

defineProps<{ notice?: string }>();
const emit = defineEmits<{ signedOut: [message: string] }>();
const daySection = ref<InstanceType<typeof DashboardSection> | null>(null);
const logoutDialog = ref<HTMLDialogElement>();
const signingOut = ref(false);
const downloadHref = productDownloadHref();
const auth = useAuthStore();
const plans = usePlansStore();
const checks = useChecksStore();
const reminders = useReminders();
const durationPrefs = useDurationChartPrefsStore();
const localeStore = useLocaleStore();
const marketplace = useMarketplaceStore();
const i18n = useI18nStore();
const { get } = useApi();

// Phone WebView: start on the form login. ASCII terminal banners overflow on narrow screens.
const compact = useCompactLayout();
const authMode = ref<'terminal' | 'graphic'>(isNativePlatform() || compact.value ? 'graphic' : 'terminal');
const marketplaceOpen = ref(false);
const userSettingsOpen = ref(false);
const userSettingsSection = ref<'account' | 'ai' | 'profile' | 'theme' | 'chatgpt-local-sync' | 'ai-journal'>('ai');
const activeWidget = ref<string | null>(null);

const showPluginChrome = computed(() => !isNativePlatform());
const installedWidgets = computed(() =>
  showPluginChrome.value ? marketplace.installedWidgets : [],
);
const isDashboardLoading = ref(false);
const dashboardReady = ref(false);
const coreLoaded = ref(false);
const { activeSection, mounted, scrollTo, loaded } = useSectionNavigation(coreLoaded);
watch(coreLoaded, ready => {
  if (ready && !signingOut.value) void reminders.restore(auth.userId);
});
const dashboardError = ref(false);
const restoreError = ref(false);

watch(
  () => localeStore.locale,
  (locale) => {
    i18n.setLocale(locale);
    document.documentElement.lang = locale;
  },
  { immediate: true },
);

const sections = computed(() => [
  { id: 's1', label: i18n.t('nav.now', 'Now') },
  { id: 's2', label: i18n.t('nav.day', 'Day') },
  { id: 's3', label: i18n.t('nav.week', 'Week') },
  { id: 's4', label: i18n.t('nav.month', 'Month') },
  { id: 's5', label: i18n.t('nav.year', 'Year') },
]);

const loaderText = computed(() => i18n.t('app.loader', 'Loading your dashboard...'));

function t(key: string, fallback: string) {
  return i18n.t(key, fallback);
}


const lastSync = ref('');
let dashboardLoadSeq = 0;

useForegroundRefresh(() => {
  if (!coreLoaded.value || signingOut.value || !auth.isLoggedIn || auth.expired) return false;
  reminders.syncPaused = true;
  return true;
}, loadDashboard);

async function loadDashboard() {
  if (!auth.isLoggedIn || signingOut.value) return;
  const seq = ++dashboardLoadSeq;
  const { sessionVersion, userId } = auth;
  const current = () => seq === dashboardLoadSeq && sessionVersion === auth.sessionVersion
    && !signingOut.value && !auth.expired;
  // Show shell immediately so a hung API/plugin can't leave a white screen.
  // Also required after login: auth children unmount once isLoggedIn flips, so
  // we must not rely on their @login emit (it can fire after unmount).
  dashboardReady.value = true;
  isDashboardLoading.value = !coreLoaded.value;

  dashboardError.value = false;
  try {
    if (coreLoaded.value) {
      reminders.syncPaused = true;
      const me = await get<AuthAccount>('/auth/me');
      if (!current()) return;
      if (userId ? me.userId !== userId : me.username !== auth.currentUser) {
        auth.expired = true;
        return;
      }
      setBusinessZone(me.timeZone);
      getAppDayClock().handleForeground();
      auth.isAdmin = me.isAdmin;
      auth.currentUser = me.username;
    }
    const now = businessNow();
    const year = now.getFullYear();
    const month = now.getMonth() + 1;
    await Promise.all([
      plans.fetch(),
      checks.fetchMonth(year, month),
      checks.fetchMonth(month === 1 ? year - 1 : year, month === 1 ? 12 : month - 1),
    ]);
    if (!current()) return;
    if (coreLoaded.value) await reminders.afterRefresh(userId);
    if (!current()) return;
    coreLoaded.value = true;
    lastSync.value = new Date().toLocaleString();
  } catch {
    if (current()) dashboardError.value = true;
  } finally {
    if (seq === dashboardLoadSeq) isDashboardLoading.value = false;
  }
}

async function loadPlugins() {
  // Themes are built-in. Native devices never enumerate desktop widgets.
  const themes = marketplace.loadActiveTheme();
  if (showPluginChrome.value) {
    await marketplace.loadMyPlugins();
    if (!auth.sessionSignal.aborted) await marketplace.loadAvailableManifests();
  }
  await themes;
}

watch(
  () => auth.isLoggedIn,
  (loggedIn) => {
    if (loggedIn) {
      void loadDashboard();
      void loadPlugins().catch(() => {});
      return;
    }
    dashboardReady.value = false;
    isDashboardLoading.value = false;
  },
);

watch(() => auth.expired, expired => {
  if (expired) void logout();
});

async function logout() {
  if (signingOut.value) return;
  signingOut.value = true;
  logoutDialog.value?.showModal();
  const result = await daySection.value?.finishEditing();
  if (result === 'unidentified' && !window.confirm('日记未同步，旧版服务无法绑定草稿。放弃未保存的内容并退出？')) {
    signingOut.value = false;
    logoutDialog.value?.close();
    return;
  }

  ++dashboardLoadSeq;
  let notice = result === 'retained' ? '日记未同步。请在关闭此窗口前用原账号登录，在复盘中恢复草稿。' : '';
  if (auth.expired) notice = '登录已过期，请重新登录。' + notice;
  durationPrefs.clear();
  const [fish, alerts, session] = await Promise.allSettled([
    controlFish('stop'), reminders.detach(auth.userId), auth.logout(),
  ]);
  if (fish.status === 'rejected') notice += ' 无法确认 FishTime 状态，请关闭桌面应用。';
  if (alerts.status === 'rejected') notice += ' 未能清除本机通知，请在系统设置中检查。';
  if (session.status === 'rejected') notice += ' 无法确认设备登录凭据已清除，请清除本机应用数据后再交给他人使用。';
  marketplace.clear();
  history.replaceState({}, '', location.pathname + location.search);
  emit('signedOut', notice);
}

function openUserSettings(section: 'account' | 'ai' | 'profile' | 'theme' | 'chatgpt-local-sync' | 'ai-journal') {
  userSettingsSection.value = section;
  userSettingsOpen.value = true;
}

async function restoreLogin() {
  const { token, sessionVersion } = auth;
  if (!token) return;
  restoreError.value = false;
  try {
    const me = await get<AuthAccount>('/auth/me');
    if (sessionVersion !== auth.sessionVersion || signingOut.value) return;
    if (!me.username) throw new Error('Invalid account');
    await auth.setAuth(token, me.username, me.isAdmin, me.userId, me.timeZone);
  } catch {
    if (sessionVersion === auth.sessionVersion && !auth.expired) restoreError.value = true;
  }
}

onMounted(() => {
  void restoreLogin();
});

</script>

<style scoped>
.sync-warning {
  position: fixed; z-index: 49; top: calc(60px + env(safe-area-inset-top, 0px)); left: 50%;
  transform: translateX(-50%); width: min(440px, 94vw); padding: 4px 12px;
  display: flex; gap: 8px; align-items: center; font-size: 13px;
  background: var(--surface); color: var(--dark); border: 1px solid var(--faint); border-radius: 8px;
}
.sync-warning button { flex-shrink: 0; min-height: 44px; text-decoration: underline; }
.logout-dialog { border: none; padding: 24px; border-radius: 12px; }
.logout-dialog::backdrop { background: #f7f6f3; }
.auth-notice {
  position: fixed;
  z-index: 10001;
  bottom: 50px;
  left: 50%;
  transform: translateX(-50%);
  width: min(420px, 90vw);
  background: var(--surface);
  color: var(--dark);
  padding: 12px;
}

.auth-download {
  position: fixed;
  left: 50%;
  bottom: calc(20px + env(safe-area-inset-bottom, 0px));
  transform: translateX(-50%);
  z-index: 2;
  display: grid; place-items: center; min-height: 44px; padding: 0 10px;
  font-size: 13px;
  color: var(--muted);
  text-decoration: none;
}
.auth-graphic .auth-download { position: static; transform: none; }
.session-state { min-height: 70vh; display: grid; place-content: center; text-align: center; padding: 1rem; }
.session-state button { cursor: pointer; padding: 12px; margin: 6px; border: 1px solid var(--faint); border-radius: 8px; }
.auth-download:hover {
  color: var(--dark);
}
</style>
