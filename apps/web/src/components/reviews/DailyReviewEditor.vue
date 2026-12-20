<template>
  <div v-if="active" class="day-secondary-pane day-secondary-pane-review">
    <details v-for="{ id, date, content } in recovery" :key="id" class="review-recovery">
      <summary>{{ date }} 有未同步草稿，关闭此窗口后将清除</summary>
      <pre>{{ content || '（清空日记）' }}</pre>
      <button type="button" :disabled="busy || composing" @click="recover(id, date, content)">恢复到该日</button>
      <button type="button" :disabled="busy" @click="discard(id, date)">放弃草稿</button>
    </details>
    <details v-for="(content, date) in failed" :key="'failed-' + date" class="review-recovery review-failed">
      <summary>{{ date }} 尚未保存，草稿仅保留在此窗口。可展开复制或重试。</summary>
      <pre>{{ content || '（清空日记）' }}</pre>
      <button type="button" :disabled="busy" @click="retry(date)">重试保存 {{ date }}</button>
      <small>仅今天和昨天可写入。更早的草稿请复制留存。</small>
    </details>
    <div class="review-date-label">{{ dateLabel }}</div>
    <div v-for="(remote, date) in conflicts" :key="'conflict-' + date" class="review-conflict" :data-day="date">
      <strong role="alert">{{ date }} 有两个版本，已暂停自动保存</strong>
      <p>请对比两份内容。可先复制需要的文字，再选择保留哪一份。</p>
      <b>云端日记</b>
      <pre class="review-remote-text">{{ remote.content || '（空白）' }}</pre>
      <b>本机草稿</b>
      <pre class="review-local-text">{{ drafts[date] || '（清空日记）' }}</pre>
      <div class="review-choices">
        <button type="button" class="review-use-server" :disabled="busy || composing"
                @click="resolve(date, 'server', remote.version)">保留云端日记</button>
        <button type="button" class="review-use-local" :disabled="busy || composing"
                @click="resolve(date, 'local', remote.version)">用本机草稿替换</button>
      </div>
    </div>
    <p v-if="loadStatus === 'error'" class="review-load-error" role="alert">
      无法确认 {{ day }} 的日记版本，请检查网络和服务版本。
      <button type="button" @click="editor.loadCurrent()">重试读取</button>
    </p>
    <p v-else-if="loadStatus === 'loading'" role="status">正在读取日记，输入内容暂存于本机…</p>
    <textarea
      v-if="editingDate === day && (loadStatus !== 'error' || day in drafts)"
      :key="day"
      v-model="text"
      :data-date="day"
      class="review-textarea"
      :aria-label="dateLabel + ' 日记'"
      :readonly="busy || loadStatus === 'error'"
      :placeholder="i18n.t('review.placeholder', '记录今日复盘、思考或感想...')"
      @compositionstart="editor.startComposition()"
      @compositionend="onCommit"
      @input="onInput"
      @change="onCommit"
    ></textarea>
    <div v-if="loadStatus === 'ready' && !conflicts[day]" class="review-save-row">
      <span class="review-manual-hint">{{ composing ? '正在输入，选字后保存' : i18n.t('review.hint', '手写记录，自动保存') }}</span>
      <button
        type="button"
        class="review-save-hint"
        :disabled="saveStatus !== 'error' || busy || composing"
        aria-live="polite"
        :class="composing ? '' : saveStatus"
        @click="retry(day)"
      >{{ composing ? '' : saveLabel }}</button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { businessNow } from '@/shared/clock/businessTime';
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { useAuthStore } from '@/features/auth/model/useAuthStore';
import { useReviewsStore } from '@/features/reviews/model/useReviewsStore';
import { finishReviews, retainDraft, reviewRecovery } from '@/features/reviews/model/reviewRecovery';
import { createDailyReviewSession, type ReviewEntry } from '@/features/reviews/model/dailyReviewSession';
import { useReviewRefresh } from '@/features/reviews/model/useReviewRefresh';
import { useI18nStore } from '@/shared/i18n/useI18nStore';

const props = defineProps<{ active: boolean; day: string }>();
const auth = useAuthStore();
const reviews = useReviewsStore();
const i18n = useI18nStore();
const owner = auth.userId;
const recovery = reviewRecovery(owner);
const editor = createDailyReviewSession({
  now: () => businessNow(),
  persist: reviews.persist,
  load: reviews.readDay,
});
const text = ref('');
const busy = ref(false);
const composing = ref(false);
const editingDate = ref(editor.getEditingDate());
const saveStatus = ref(editor.getStatus());
const loadStatus = ref(editor.getLoadStatus());
const failed = ref<Record<string, string>>({});
const drafts = ref<Record<string, string>>({});
const conflicts = ref<Record<string, ReviewEntry>>({});
let savedTimer: ReturnType<typeof setTimeout> | undefined;
let finished = false;

const dateLabel = computed(() => {
  const [year, month, day] = props.day.split('-').map(Number);
  return i18n.locale === 'zh-CN'
    ? year + '年' + month + '月' + day + '日'
    : new Date(year, month - 1, day).toLocaleDateString('en-US', { dateStyle: 'long' });
});
const saveLabel = computed(() => {
  if (saveStatus.value === 'saving') return i18n.t('review.saving', '保存中…');
  if (saveStatus.value === 'saved') return i18n.t('review.saved', '已保存');
  if (saveStatus.value === 'error') return i18n.t('review.save_failed', '保存失败，重试');
  return '';
});

function sync() {
  if (editingDate.value !== editor.getEditingDate()) {
    clearTimeout(savedTimer);
    editingDate.value = editor.getEditingDate();
    saveStatus.value = editor.getStatus();
  }
  composing.value = editor.isComposing();
  if (!composing.value) text.value = editor.getText();
  loadStatus.value = editor.getLoadStatus();
  drafts.value = editor.unsaved();
  failed.value = editor.failedDrafts();
  conflicts.value = editor.conflicts();
}

function onInput(event: Event) {
  const field = event.target as HTMLTextAreaElement;
  if (field.dataset.date !== editingDate.value || busy.value) return;
  if ((event as InputEvent).isComposing) editor.startComposition();
  else editor.noteInput(field.value);
}

function onCommit(event: Event) {
  const field = event.target as HTMLTextAreaElement;
  // Some Android keyboards emit no input after compositionend. Others emit
  // both. Use the final DOM value, and never schedule the provisional model.
  if (field.dataset.date !== editingDate.value || !editor.isComposing()) return;
  // Chromium can delete the whole selection on IME cancellation. A plain
  // change (e.g. a blur mid-composition) is not evidence of a commit either.
  const cancelled = event.type !== 'compositionend' || (event as CompositionEvent).data === '';
  editor.endComposition(cancelled ? editor.getText() : field.value);
  if (cancelled) field.value = editor.getText();
}

async function finishEditing() {
  const state = await finishReviews(editor, owner);
  finished = state !== 'unidentified';
  return state;
}
defineExpose({ finishEditing });

function removeDraft(id: number) {
  const index = recovery?.findIndex(draft => draft.id === id) ?? -1;
  if (index >= 0) recovery?.splice(index, 1);
}

function discard(id: number, date: string) {
  if (recovery && window.confirm('放弃 ' + date + ' 的未同步草稿？')) removeDraft(id);
}

async function recover(id: number, date: string, content: string) {
  if (!recovery || busy.value) return;
  busy.value = true;
  try {
    await editor.flushAll();
    if (date in editor.unsaved()) {
      window.alert('请先处理该日正在编辑的草稿。');
      return;
    }
    let current = await reviews.readDay(date);
    if (current.content !== content) {
      if (!window.confirm('恢复草稿将覆盖 ' + date + ' 当前的日记。继续吗？\n\n' + (current.content || '（空白）'))) return;
      current = await reviews.restore(date, content, current.version);
    }
    if (editingDate.value === date && props.day === date) editor.attach(date, current);
    removeDraft(id);
  } catch (error) {
    if (!auth.sessionSignal.aborted) window.alert((error as {status?: number})?.status === 409
      ? '其他设备刚刚更新了日记，请重新对比。草稿已保留。'
      : '恢复未完成，请检查网络后重试。草稿已保留。');
  } finally {
    busy.value = false;
  }
}

async function resolve(day: string, choice: 'server' | 'local', version: number) {
  if (busy.value || composing.value) return;
  if (choice === 'local' && !window.confirm('确定用本机草稿替换 ' + day + ' 的云端日记？')) return;
  if (choice === 'server' && recovery) {
    retainDraft(recovery, day, drafts.value[day]);
  }
  busy.value = true;
  try {
    await editor.resolveConflict(day, choice, version);
  } finally {
    busy.value = false;
  }
}

async function retry(day: string) {
  busy.value = true;
  try { await editor.retry(day); } finally { busy.value = false; }
}

function background() { void editor.flush(); }
function refresh() {
  if (!finished && !busy.value) void editor.refresh();
}
useReviewRefresh(refresh);

watch(() => props.day, () => { void editor.applyNow(); });
watch([() => reviews.versionOf(props.day), busy, composing, saveStatus], ([version]) => {
  if (version !== undefined && !busy.value) {
    editor.acceptConfirmed(props.day, { version, content: reviews.getReview(props.day) });
  }
});
watch(() => props.active, active => {
  if (active) refresh();
  else {
    if (editor.isComposing()) editor.endComposition(editor.getText());
    background();
  }
});
// A conflict inserts a comparison above the field. Keep both choices
// reachable above the soft keyboard without interrupting a composition.
watch([() => conflicts.value[props.day]?.version, composing, () => props.active], ([version, pending, active]) => {
  if (!active || pending || version === undefined) return;
  const card = document.querySelector<HTMLElement>('.review-conflict[data-day="' + props.day + '"]');
  card?.scrollIntoView({ block: 'nearest' });
}, { flush: 'post' });

const stopSync = editor.onChange(sync);
const stopStatus = editor.onStatus(date => {
  sync();
  if (date !== editor.getEditingDate()) return;
  saveStatus.value = editor.getStatus();
  clearTimeout(savedTimer);
  if (saveStatus.value === 'saved') savedTimer = setTimeout(() => { saveStatus.value = 'idle'; }, 2000);
});
onMounted(() => {
  window.addEventListener('plainlist:background', background);
  void editor.loadCurrent();
});
onUnmounted(() => {
  window.removeEventListener('plainlist:background', background);
  stopSync();
  stopStatus();
  clearTimeout(savedTimer);
  if (finished || auth.sessionSignal.aborted) editor.dispose();
  else void editor.flushAll().finally(() => editor.dispose());
});
</script>

<style scoped>
.review-textarea, button, .review-conflict {
  scroll-margin-top: calc(var(--pl-header-height, 56px) + 12px);
  scroll-margin-bottom: calc(var(--pl-keyboard-inset, 0px) + var(--safe-bottom, 0px) + 16px);
}
.review-textarea { font-size: 16px; }
button, summary { min-height: 44px; cursor: pointer; }
button { background: none; color: inherit; padding: 6px 10px; border: 0; font: inherit; }
button:disabled { cursor: default; }
.review-save-hint { font-size: 13px; }
.review-load-error, .review-recovery, .review-conflict { font-size: 14px; line-height: 1.55; }
.review-recovery { padding: 8px 0; }
.review-conflict { padding: 14px; border: 1px solid var(--mid); border-radius: 12px; margin-bottom: 12px; }
.review-conflict p { margin: 6px 0 12px; }
pre { white-space: pre-wrap; overflow-wrap: anywhere; overflow: auto; max-height: 9em; font: inherit; margin: 6px 0 12px; user-select: text; }
.review-choices { display: flex; flex-wrap: wrap; gap: 8px; }
.review-choices button { flex: 1 1 130px; border: 1px solid var(--mid); border-radius: 8px; }
.review-use-server { background: var(--dark); color: var(--surface); }
</style>
