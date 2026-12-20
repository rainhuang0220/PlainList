<template>
  <div class="chatgpt-source">
    <div class="sync-block">
      <p class="status" role="status">
        <span class="dot" :class="card.variant" />
        <span>{{ sync?.headline ?? card.headline }}</span>
      </p>
      <p v-if="sync?.body || card.body" class="copy">{{ sync?.body ?? card.body }}</p>
      <p v-if="activity.connectionError" role="alert" class="error">暂时无法刷新账号同步状态，已有记录仍可阅读。</p>
      <p v-if="card.countLine" class="meta">{{ card.countLine }}</p>
      <p v-if="card.lastUpdated" class="meta">最后同步：{{ formatSync(card.lastUpdated) }}</p>
      <p v-if="!sync && card.progressLine" class="meta">{{ card.progressLine }}</p>
      <p v-if="isDesktop && !auth.userId" class="error" role="alert">无法验证账号。请更新服务端并重新登录后再连接。</p>
      <p v-else-if="isDesktop" class="meta">
        {{ rootName ? '当前资料库「' + rootName + '」。' : '旧版连接需重新授权。' }}
        授权后将自动读取所选资料库的 JSON 文件，并将活动摘要同步到账号「{{ auth.currentUser }}」。
      </p>
      <p class="meta">最近一次活动日志 · {{ processingLabel(connection.lastActivityMethod) }}</p>
      <div v-if="confirming && isDesktop" class="disclosure" role="group" aria-label="连接前须知">
        <strong>同步到账号「{{ auth.currentUser }}」</strong>
        <ol>
          <li>读取所选目录下的 JSON 对话文件，在本机提取活动。授权后自动监听变更。</li>
          <li>向 PlainList 上传会话标识、时间、摘要和按日提取的事实，可能含原文片段。活动日志和周回顾可能将这些内容发给已配置的模型服务。</li>
          <li>可暂停或解除连接。解除后清除本机进度，服务端已同步内容仍保留。更换资料库会重置进度。</li>
        </ol>
        <button type="button" class="settings-btn-primary" :disabled="busy" @click="authorize">同意并选择目录</button>
        <button type="button" class="settings-btn-secondary" @click="confirming = false">取消</button>
      </div>
      <div class="actions">
        <button v-if="isDesktop && !rootName" type="button" class="settings-btn-primary" :disabled="busy || !syncTicket" @click="choose">连接本地资料库</button>
        <button v-if="card.connected || connection.journalCount > 0" type="button" class="settings-btn-primary" @click="emit('openAiJournal')">查看周度洞察</button>
        <a
          v-if="card.showDesktopDownload && !activity.connectionError"
          class="text-link"
          href="https://github.com/rainhuang0220/PlainList/releases/latest"
          target="_blank"
          rel="noreferrer"
        >下载 Desktop</a>
        <button v-if="isDesktop && rootName" type="button" class="settings-btn-secondary" :disabled="busy || status !== 'enabled' || sync?.phase === 'processing'" @click="checkNow">
          {{ sync?.phase === 'processing' ? '正在检查…' : sync?.phase && ['failed', 'partial', 'unavailable'].includes(sync.phase) ? '重试同步' : '立即检查' }}
        </button>
        <button v-if="controlReportPending" type="button" class="settings-btn-secondary" :disabled="busy" @click="retryControlReport">重试更新账号状态</button>
        <button v-else-if="error || activity.connectionError || !isDesktop" type="button" class="settings-btn-secondary" :disabled="busy || refreshing" @click="refresh">
          {{ refreshing ? '刷新中…' : '刷新连接状态' }}
        </button>
        <button v-if="isDesktop && rootName" type="button" class="settings-btn-secondary" :disabled="busy || !syncTicket" @click="choose">重新选择资料库</button>
        <button v-if="isDesktop && status === 'enabled'" type="button" class="settings-btn-secondary" :disabled="busy" @click="pause">暂停</button>
        <button v-if="isDesktop && status === 'paused'" type="button" class="settings-btn-secondary" :disabled="busy" @click="resume">继续同步</button>
        <button v-if="isDesktop && rootName" type="button" class="settings-btn-secondary" :disabled="busy" @click="disconnect">解除连接</button>
      </div>
      <ChatgptSourceHistory :key="auth.sessionVersion" />
      <p v-if="controlReportPending" class="error" role="alert">本机设置已生效，其他设备仍可能显示旧状态。</p>
      <p v-else-if="error" class="error" role="alert">无法更新连接状态，请刷新后重试。</p>
    </div>
  </div>
</template>
<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import ChatgptSourceHistory from './ChatgptSourceHistory.vue';
import { processingLabel } from '@/features/chatgpt-activity/processingLabel';
import { useActivityStatus } from '@/features/chatgpt-activity/useActivityStatus';
import { useApi } from '@/shared/api/useApi';
import { controlReportPending, desktopSyncBridge, syncTicket, syncState, syncProgress } from '@/features/chatgpt-activity/desktopSync';
import type { SyncSummary } from '@/features/chatgpt-activity/syncChatgptActivity';
import { useAuthStore } from '@/features/auth/model/useAuthStore';
import { useChatgptActivityStore } from '@/features/chatgpt-activity/useChatgptActivityStore';
import { presentChatgptActivityCard } from '@/features/chatgpt-activity/presentChatgptActivityCard';

const emit = defineEmits<{ openAiJournal: [] }>();
const auth = useAuthStore();
const activity = useChatgptActivityStore();
const status = ref('disabled');
const rootName = ref<string | null>(null);
const busy = ref(false);
const sync = useActivityStatus();
const { post } = useApi();
const refreshing = ref(false);
const error = ref(false);
const lastSyncAt = ref<string | null>(null);
const lastResult = ref<SyncSummary | null>(null);
const desktop = desktopSyncBridge();
const isDesktop = Boolean(desktop);
const connection = computed(() => activity.connection);
const card = computed(() => presentChatgptActivityCard({
  isDesktop,
  localStatus: status.value,
  rootName: rootName.value,
  connection: {
    status: connection.value.status,
    viaDesktop: connection.value.viaDesktop,
    lastSyncedAt: isDesktop ? lastSyncAt.value : connection.value.lastSyncedAt,
    displayState: connection.value.displayState,
    checked: isDesktop ? undefined : connection.value.checked,
    processed: isDesktop ? undefined : connection.value.processed,
    journalCount: connection.value.journalCount,
    earliestJournalDate: connection.value.earliestJournalDate,
  },
  lastResult: isDesktop ? syncProgress.value ?? lastResult.value : null,
}));

function formatSync(value: string) {
  try {
    const date = new Date(value);
    const now = new Date();
    const time = date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
    if (date.toDateString() === now.toDateString()) return `今天 ${time}`;
    return `${date.getMonth() + 1} 月 ${date.getDate()} 日 ${time}`;
  } catch {
    return value;
  }
}

let request = 0;
async function refresh() {
  const current = ++request;
  const ticket = syncTicket.value;
  refreshing.value = true;
  try {
    const [, local] = await Promise.allSettled([activity.fetchConnection(), ticket && desktop ? desktop.status(ticket) : null]);
    if (local.status === 'rejected') throw local.reason;
    const result = local.value;
    if (!result) return;
    if (current !== request || syncTicket.value !== ticket) return;
    status.value = result.status;
    rootName.value = result.rootName;
    lastSyncAt.value = result.lastSyncAt;
    lastResult.value = result.lastResult;
    error.value = false;
  } catch {
    if (current === request) error.value = true;
  } finally {
    if (current === request) refreshing.value = false;
  }
}

watch([syncTicket, () => auth.sessionVersion], () => {
  request++;
  status.value = 'disabled';
  rootName.value = null;
  lastSyncAt.value = null;
  lastResult.value = null;
  busy.value = false;
  error.value = false;
  if (auth.isLoggedIn && (!desktop || syncTicket.value)) void refresh();
}, { immediate: true });

function checkNow() { window.dispatchEvent(new CustomEvent('chatgpt-activity:check-now')); }

async function reportControl(ticket: string) {
  const state = syncState.value;
  if (state !== 'paused' && state !== 'disabled') return;
  let failed = false;
  try {
    await post('/chatgpt-activity/connection', { syncState: state });
  } catch {
    failed = true;
  }
  if (syncTicket.value === ticket && syncState.value === state) controlReportPending.value = failed;
}

async function retryControlReport() {
  const ticket = syncTicket.value;
  if (!ticket || busy.value || !controlReportPending.value) return;
  busy.value = true;
  try {
    await reportControl(ticket);
    if (syncTicket.value === ticket) await refresh();
  } finally {
    if (syncTicket.value === ticket) busy.value = false;
  }
}

async function changeLibrary(action: 'choose' | 'pause' | 'resume' | 'disconnect') {
  const ticket = syncTicket.value;
  if (!desktop || !ticket || busy.value) return;
  busy.value = true;
  error.value = false;
  window.dispatchEvent(new CustomEvent('chatgpt-activity:pause'));
  try {
    if (action === 'choose') {
      const result = await desktop.chooseDirectory(ticket);
      if (result.canceled && status.value !== 'enabled') return;
    } else if (action === 'disconnect') {
      await desktop.disable(ticket);
    } else {
      await desktop.setPaused(ticket, action === 'pause');
    }
    if (syncTicket.value !== ticket) return;
    if (action === 'choose' || action === 'resume') {
      checkNow();
    } else {
      syncState.value = action === 'pause' ? 'paused' : 'disabled';
      syncProgress.value = undefined;
      await reportControl(ticket);
    }
    if (syncTicket.value !== ticket) return;
    await refresh();
  } catch {
    if (syncTicket.value === ticket) {
      if (status.value === 'enabled') checkNow();
      error.value = true;
    }
  } finally {
    if (syncTicket.value === ticket) busy.value = false;
  }
}
const confirming = ref(false);
function choose() { confirming.value = true; }
async function authorize() {
  confirming.value = false;
  await changeLibrary('choose');
}
const pause = () => changeLibrary('pause');
const resume = () => changeLibrary('resume');
function disconnect() {
  if (window.confirm('解除当前账号的资料库连接并清除本机同步进度？已同步的活动记录会保留。')) {
    void changeLibrary('disconnect');
  }
}
const onSynced = () => void refresh();
const onProgress = (event: Event) => { lastResult.value = (event as CustomEvent<SyncSummary>).detail; };
onMounted(() => {
  window.addEventListener('chatgpt-activity:synced', onSynced);
  window.addEventListener('chatgpt-activity:progress', onProgress);
});
onUnmounted(() => {
  request++;
  window.removeEventListener('chatgpt-activity:synced', onSynced);
  window.removeEventListener('chatgpt-activity:progress', onProgress);
});
</script>
<style scoped>
.disclosure { border: 1px solid var(--faint); padding: 12px; font-size: 13px; line-height: 1.7; }
.disclosure li { margin: 5px 0; }
.chatgpt-source {
  display: block;
  width: 100%;
}
.sync-block {
  border: 1px solid var(--faint);
  border-radius: var(--r);
  background: var(--surface);
  padding: 14px 16px;
}
.status {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  font-size: 14px;
  line-height: 1.5;
  color: var(--dark);
}
.dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--muted);
  flex: 0 0 auto;
}
.dot.desktop-connected,
.dot.web-connected,
.dot.web-bootstrapping,
.dot.web-waiting {
  background: var(--dark);
}
.dot.desktop-paused,
.dot.web-empty {
  background: var(--mid);
}
.copy {
  margin: 8px 0 0;
  font-size: 13px;
  line-height: 1.5;
  color: var(--muted);
}
.meta {
  margin: 8px 0 0;
  font-size: 13px;
  line-height: 1.5;
  color: var(--muted);
}
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  margin-top: 16px;
}
.settings-btn-primary,
.settings-btn-secondary {
  border: 1px solid var(--faint);
  padding: 8px 14px;
  font-size: 12px;
  letter-spacing: 0.06em;
  cursor: pointer;
  border-radius: var(--r);
  font-family: inherit;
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
.settings-btn-primary:disabled,
.settings-btn-secondary:disabled {
  opacity: 0.5;
  cursor: default;
}
.text-link {
  font-size: 13px;
  line-height: 1.5;
  color: var(--mid);
  text-decoration: none;
}
.text-link:hover {
  color: var(--dark);
}
.error {
  margin: 12px 0 0;
  color: #b42318;
  font-size: 13px;
}
@media (max-width: 640px) {
  .sync-block { padding: 10px; overflow-wrap: anywhere; }
  .actions button, .disclosure button, .text-link {
    display: inline-flex; align-items: center; padding: 12px; line-height: 20px;
  }
}
</style>
