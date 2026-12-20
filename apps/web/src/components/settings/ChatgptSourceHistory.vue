<template>
  <details @toggle="toggle">
    <summary>查看和排除活动来源</summary>
    <label>活动日期
      <input v-model="date" type="date" :disabled="saving" @change="load">
    </label>
    <p v-if="error" role="alert">{{ error }} <button type="button" :disabled="saving" @click="load">重新读取</button></p>
    <p v-if="loading" role="status">正在读取来源…</p>
    <p v-else-if="!error && !sources.length && date">当天没有可用的 ChatGPT 活动。</p>
    <p v-if="notice" role="status">{{ notice }}</p>
    <div v-for="source in sources" :key="source.id" class="source">
      <strong>ChatGPT 会话 #{{ source.id }} · {{ source.date }}</strong>
      <ul v-if="source.summaries.length">
        <li v-for="text in source.summaries" :key="text">{{ text }}</li>
      </ul>
      <p v-else>这条来源没有可显示的活动摘要。</p>
      <template v-if="confirming === source.id">
        <p>此会话当天的所有活动将永久排除，后续同步也不会恢复。其他日期和手写日记不受影响。</p>
        <button type="button" :disabled="saving" @click="exclude(source)">{{ saving ? '排除中…' : '确认排除' }}</button>
        <button type="button" :disabled="saving" @click="confirming = null">取消</button>
      </template>
      <button v-else type="button" :disabled="saving" :aria-label="'排除会话 ' + source.id + ' 当天的活动'"
              @click="confirming = source.id">排除当天活动</button>
    </div>
  </details>
</template>
<script setup lang="ts">
import { businessNow } from '@/shared/clock/businessTime';
import { ref } from 'vue';
import { toDateKey } from '@plainlist/shared';
import { useChatgptActivityStore, type ChatgptSourceDay } from '@/features/chatgpt-activity/useChatgptActivityStore';
import { useAuthStore } from '@/features/auth/model/useAuthStore';

const activity = useChatgptActivityStore();
const signal = useAuthStore().sessionSignal;
const date = ref('');
const sources = ref<ChatgptSourceDay[]>([]);
const confirming = ref<number | null>(null);
const saving = ref(false);
const loading = ref(false);
const error = ref('');
const notice = ref('');
let request = 0;

function toggle(event: Event) {
  if (!(event.currentTarget as HTMLDetailsElement).open || saving.value) return;
  date.value ||= activity.connection.latestJournalDate || toDateKey(businessNow());
  void load();
}

async function load() {
  const current = ++request;
  sources.value = [];
  confirming.value = null;
  notice.value = '';
  error.value = '';
  loading.value = Boolean(date.value);
  if (!date.value) return;
  try {
    const rows = await activity.fetchSourceDays(date.value);
    if (current === request && !signal.aborted) sources.value = rows;
  } catch {
    if (current === request && !signal.aborted) error.value = '暂时无法读取来源。';
  } finally {
    if (current === request) loading.value = false;
  }
}

async function exclude(source: ChatgptSourceDay) {
  if (saving.value || signal.aborted) return;
  saving.value = true;
  error.value = '';
  notice.value = '';
  try {
    await activity.excludeSourceDay(source);
    if (signal.aborted) return;
    sources.value = sources.value.filter(item => item.id !== source.id);
    confirming.value = null;
    notice.value = '已排除，相关日志和周回顾将重新计算。';
    void activity.fetchConnection().catch(() => undefined);
  } catch {
    if (!signal.aborted) error.value = '未能确认排除结果，请重新读取来源。';
  } finally {
    saving.value = false;
  }
}
</script>
<style scoped>
details { margin-top: 14px; font-size: 13px; color: var(--mid); line-height: 1.65; }
summary { color: var(--dark); cursor: pointer; }
label { display: flex; align-items: center; gap: 10px; margin: 10px 0; flex-wrap: wrap; }
input, button { background: var(--surface); color: var(--dark); font: inherit; padding: 5px 9px; border: 1px solid var(--faint); border-radius: var(--r); }
button { cursor: pointer; margin-right: 8px; }
button:disabled { opacity: .6; cursor: default; }
.source { padding: 12px 0; border-top: 1px solid var(--faint); overflow-wrap: anywhere; }
ul { padding-left: 18px; margin: 6px 0; }
p { margin: 6px 0; }
</style>
