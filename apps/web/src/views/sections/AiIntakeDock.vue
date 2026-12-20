<template>
  <div class="ai-intake" :class="{ open: open, busy: intake.loading, has: intake.drafts.length > 0 }">
    <button
      ref="triggerEl"
      class="ai-intake-trigger"
      aria-haspopup="dialog"
      :aria-expanded="open"
      :class="{ active: open }"
      :title="t('intake.trigger_hint', '把脑子里的一团话直接整理成今日计划')"
      @click="toggleOpen"
    >
      <span class="ai-intake-trigger-icon" aria-hidden="true">
        <span class="ai-intake-trigger-dot"></span>
      </span>
      <span class="ai-intake-trigger-label">
        {{ open ? t('intake.trigger_close', '收起 AI 速记') : t('intake.trigger_open', 'AI 速记') }}
      </span>
    </button>

    <span role="status" class="ai-intake-saved">{{ savedMessage }}</span>
    <Teleport to="body">
      <Transition name="ai-intake-pop">
        <div
          v-if="open"
          class="ai-intake-panel"
          :style="panelStyle"
          @click.stop
          role="dialog" aria-modal="true" aria-labelledby="intake-title"
        >
          <div class="ai-intake-head">
            <div class="ai-intake-headline">
              <div class="ai-intake-kicker">
                <span class="ai-intake-kicker-dot"></span>
                {{ t('intake.kicker', 'INTAKE · 自然语言入清单') }}
              </div>
              <div id="intake-title" class="ai-intake-title">{{ t('intake.title', '说人话，我来排今天') }}</div>
              <div class="ai-intake-subtitle">{{ t('intake.subtitle', '说说今天想做的事，整理成清单后可以逐条修改，再一次加入。') }}</div>
            </div>
            <button class="ai-intake-close" :title="t('intake.close', '关闭')" :aria-label="t('intake.close', '关闭')" @click="closePanel">×</button>
          </div>

          <div class="ai-intake-input-shell" :class="{ focused: textareaFocused, busy: intake.loading }">
            <textarea
              ref="inputEl" data-initial-focus
              :aria-label="t('intake.trigger_open', 'AI 速记')"
              v-model="text"
              class="ai-intake-input"
              rows="3"
              spellcheck="false"
              :placeholder="rotatingPlaceholder"
              :disabled="intake.loading || intake.committing"
              @focus="textareaFocused = true"
              @blur="textareaFocused = false"
              @keydown.meta.enter.prevent="submit"
              @keydown.ctrl.enter.prevent="submit"
            ></textarea>
            <div class="ai-intake-input-meta">
              <span class="ai-intake-counter" :class="{ over: text.length > 1800 }">{{ text.length }}/2000</span>
              <span class="ai-intake-shortcut">{{ t('intake.shortcut', '⌘ / Ctrl + Enter 整理') }}</span>
            </div>
            <div class="ai-intake-shimmer" aria-hidden="true"></div>
          </div>

          <div class="ai-intake-help">{{ t('intake.prepare_help', '整理会重新生成候选。清空草稿只丢弃原文和候选。这两步都不会改动已有清单。') }}</div>
          <div class="ai-intake-actions">
            <div class="ai-intake-status" role="status">
              <template v-if="intake.committing">{{ t('intake.committing', '提交中…') }}</template>
              <template v-else-if="intake.loading">
                <span class="ai-intake-think">
                  <span></span><span></span><span></span>
                </span>
                {{ t('intake.parsing', '正在拆解你说的这一串…') }}
              </template>
              <template v-else-if="sourceChanged">
                <span class="ai-intake-status-err" role="alert">原文已修改，请重新整理后再加入清单。</span>
              </template>
              <template v-else-if="intake.error">
                <span role="alert" class="ai-intake-status-err">{{ intake.error }}</span>
                <button v-if="retryKind" ref="retryEl" class="ai-intake-retry"
                        :disabled="retryKind === 'commit' && cannotCommit"
                        @click="retryKind === 'parse' ? submit() : commitAll()">
                  {{ retryKind === 'parse' ? t('intake.retry_parse', '重试整理') : t('intake.retry_save', '重试提交') }}
                </button>
              </template>
              <template v-else-if="intake.lastResponse && intake.drafts.length">
                <span class="ai-intake-status-tag" :class="intake.lastResponse.source">
                  {{ intake.lastResponse.source === 'ai' ? t('intake.tag.ai', 'MODEL') : t('intake.tag.fallback', 'LOCAL') }}
                </span>
                <span class="ai-intake-status-text">{{ statusCopy }}</span>
              </template>
              <template v-else-if="intake.clearOnly">
                <span class="ai-intake-status-text">{{ t('intake.clear.review', '请先核对待删除的任务。') }}</span>
              </template>
              <template v-else-if="intake.lastResponse && !intake.drafts.length">
                <span class="ai-intake-status-text">{{ t('intake.empty_after_parse', '没有解析出条目，可以再说一遍？') }}</span>
              </template>
              <template v-else>
                <span class="ai-intake-status-text muted">{{ t('intake.idle', '等你输入。') }}</span>
              </template>
            </div>

            <div class="ai-intake-buttons">
              <button v-if="intake.loading" class="ai-intake-clear ai-intake-cancel" @click="intake.cancelParse()">
                {{ t('intake.cancel', '取消整理') }}
              </button>
              <button v-else class="ai-intake-clear" :disabled="intake.committing || (!text && !intake.drafts.length)" @click="clearAll">
                {{ t('intake.clear_drafts', '清空草稿') }}
              </button>
              <button
                class="ai-intake-submit"
                :disabled="!text.trim() || intake.loading || intake.committing"
                @click="submit"
              >
                <span class="ai-intake-submit-dot"></span>
                {{ intake.loading ? t('intake.parsing_short', '整理中…') : t('intake.parse', '整理为今日清单') }}
              </button>
            </div>
          </div>

          <div
            v-if="intake.lastResponse?.notes && intake.lastResponse.source === 'fallback'"
            class="ai-intake-banner warn"
          >
            <span class="ai-intake-banner-tag">{{ t('intake.banner.fallback_tag', '降级提示') }}</span>
            <span class="ai-intake-banner-text">{{ intake.lastResponse.notes }}</span>
          </div>

          <div
            v-if="intake.clearDirective?.clearTodayTodos && text.trim() === intake.sourceText"
            class="ai-intake-clear-card"
            :class="{ active: intake.clearTodos }"
          >
            <label class="ai-intake-clear-row">
              <input
                type="checkbox"
                class="ai-intake-clear-check"
                :checked="intake.clearTodos"
                :disabled="intake.committing || !currentTodoCount || (!intake.drafts.length && !intake.clearOnly)"
                @change="onToggleClear($event)"
              />
              <div class="ai-intake-clear-body">
                <div class="ai-intake-clear-head">
                  <span class="ai-intake-clear-tag">{{ t('intake.clear.tag', '可选操作') }}</span>
                  <span class="ai-intake-clear-title">
                    {{ t('intake.clear.title', '删除 {day} 的 {n} 项未完成任务', { day: sessionDateKey, n: currentTodoCount }) }}
                  </span>
                </div>
                <div class="ai-intake-clear-meta">
                  {{ t('intake.clear.kept', '保留习惯和 {n} 项已完成任务。勾选后仍需确认。', { n: intake.completedCount }) }}
                </div>
                <div v-if="intake.clearDirective?.matchedText" class="ai-intake-clear-quote">
                  <span class="ai-intake-clear-quote-mark">"</span>{{ intake.clearDirective.matchedText }}<span class="ai-intake-clear-quote-mark">"</span>
                </div>
              </div>
            </label>
            <button
              v-if="currentTodoCount > 0"
              type="button"
              class="ai-intake-clear-detail-toggle"
              :aria-expanded="clearDetailOpen"
              @click="clearDetailOpen = !clearDetailOpen"
            >
              <span class="ai-intake-clear-detail-mark">{{ clearDetailOpen ? '−' : '+' }}</span>
              {{ clearDetailOpen
                ? t('intake.clear.detail_hide', '收起待删除的任务')
                : t('intake.clear.detail_show', '查看待删除的 {n} 项任务', { n: currentTodoCount }) }}
            </button>
            <Transition name="ai-intake-fold">
              <ul v-if="clearDetailOpen && currentTodoCount > 0" class="ai-intake-clear-detail-list">
                <li v-for="todo in intake.currentTodos" :key="todo.id" class="ai-intake-clear-detail-item">
                  <span class="ai-intake-clear-detail-time">{{ todo.time }}</span>
                  <span class="ai-intake-clear-detail-name">{{ todo.name }}</span>
                </li>
              </ul>
            </Transition>
          </div>

          <div v-if="intake.lastResponse?.summary || intake.lastResponse?.advice" class="ai-intake-brief">
            <div v-if="intake.lastResponse?.summary" class="ai-intake-brief-block">
              <div class="ai-intake-brief-label">{{ t('intake.brief.summary', '今日形状') }}</div>
              <div class="ai-intake-brief-text">{{ intake.lastResponse.summary }}</div>
            </div>
            <div v-if="intake.lastResponse?.advice" class="ai-intake-brief-block accent">
              <div class="ai-intake-brief-label">{{ t('intake.brief.advice', 'AI 建议') }}</div>
              <div class="ai-intake-brief-text">{{ intake.lastResponse.advice }}</div>
            </div>
          </div>

          <TransitionGroup name="ai-intake-card" tag="div" class="ai-intake-cards" :inert="intake.committing">
            <div
              v-for="({ draft, slot, skipped, conflict }, index) in cards"
              :key="draft.draftId"
              class="ai-intake-card"
              :class="[draft.priority ? `prio-${draft.priority}` : '']"
              :style="{ '--card-delay': `${index * 50}ms` }"
            >
              <div class="ai-intake-card-row">
                <span v-if="draft.order" class="ai-intake-card-order">{{ String(draft.order).padStart(2, '0') }}</span>
                <input
                  class="ai-intake-card-name"
                  :value="draft.name"
                  :aria-label="t('intake.field.name', '事项名称')"
                  :aria-invalid="!draft.name.trim() || draft.name.trim().length > 200"
                  :placeholder="t('intake.field.name', '事项名称')"
                  @input="onNameInput(draft.draftId, $event)"
                />
                <span v-if="draft.priority === 'high'" class="ai-intake-card-prio high">{{ t('intake.prio.high', '高') }}</span>
                <span v-else-if="draft.priority === 'low'" class="ai-intake-card-prio low">{{ t('intake.prio.low', '低') }}</span>
                <button class="ai-intake-card-remove" :title="t('intake.field.remove', '丢掉这条')" @click="intake.removeDraft(draft.draftId)">×</button>
              </div>
              <div class="ai-intake-card-row meta">
                <div class="ai-intake-card-type">
                  <button
                    class="ai-intake-card-type-btn"
                    :aria-pressed="draft.type === 'habit'"
                    :class="{ active: draft.type === 'habit' }"
                    @click="setType(draft.draftId, 'habit')"
                  >{{ t('intake.field.habit', '习惯') }}</button>
                  <button
                    class="ai-intake-card-type-btn"
                    :aria-pressed="draft.type === 'todo'"
                    :class="{ active: draft.type === 'todo' }"
                    @click="setType(draft.draftId, 'todo')"
                  >{{ t('intake.field.todo', '任务') }}</button>
                </div>
                <label>{{ t('intake.start', '开始') }}
                  <input class="ai-intake-card-time" :value="draft.time" placeholder="HH:MM" maxlength="5"
                         @input="onTimeInput(draft.draftId, $event)" />
                </label>
                <label>{{ t('intake.minutes', '分钟') }}
                  <input class="ai-intake-duration" type="number" min="1" max="1440" step="1" inputmode="numeric"
                         :placeholder="t('intake.optional', '选填')" :value="draft.durationMinutes ?? ''"
                         @input="onDurationInput(draft.draftId, $event)" />
                </label>
              </div>
              <div class="ai-intake-preview" aria-live="polite">
                <span v-if="!draft.name.trim() || draft.name.trim().length > 200">{{ t('intake.invalid_name', '请填写 1 到 200 字的名称。') }}</span>
                <span v-else-if="!slot">{{ t('intake.invalid_time', '请填写有效的开始时间（如 09:00），时长可留空或填写 1 到 1440 的整数。') }}</span>
                <span v-else-if="skipped">{{ t('intake.skipped', '已跳过重复习惯') }}</span>
                <template v-else>
                  {{ slot.dateKey }} · {{ slot.start }}
                  <template v-if="slot.durationMinutes">
                    – {{ slot.crossesMidnight ? t('plan.next_day', '次日') : '' }} {{ slot.end }} · {{ slot.durationMinutes }} {{ t('intake.minutes', '分钟') }}
                    <span v-if="slot.crossesMidnight">{{ t('intake.cross_day', '跨日安排，记入开始当天。') }}</span>
                  </template>
                  <template v-else>· {{ t('intake.point', '未设时长') }}</template>
                  <strong v-if="conflict">{{ t('intake.conflict', '与「{name}」时间重叠，可修改开始时间或时长。', { name: conflict }) }}</strong>
                </template>
              </div>
              <div v-if="draft.note" class="ai-intake-card-note">{{ t('intake.original_note', '原备注') }} · {{ draft.note }}</div>
              <div v-if="draft.why && !timeSchema.safeParse(draft.why).success" class="ai-intake-card-why">
                <span class="ai-intake-card-why-mark">↳</span>
                <span>{{ draft.why }}</span>
              </div>
            </div>
          </TransitionGroup>

          <label v-if="intake.duplicateHabitCount" class="ai-intake-clear-meta">
            <input type="checkbox" v-model="intake.keepDuplicateHabits" :disabled="intake.committing" />
            {{ t('intake.keep_duplicates', '另建 {n} 个内容相同的习惯，分别打卡（默认跳过）', { n: intake.duplicateHabitCount }) }}
          </label>

          <ScheduleTimeline :rows="intake.previewRows" />

          <div v-if="intake.discarded.length" class="ai-intake-discarded">
            <button class="ai-intake-discarded-toggle" @click="discardedOpen = !discardedOpen">
              <span class="ai-intake-discarded-mark">{{ discardedOpen ? '−' : '+' }}</span>
              {{ t('intake.discarded.toggle', 'AI 丢弃了 {n} 条', { n: intake.discarded.length }) }}
            </button>
            <Transition name="ai-intake-fold">
              <ul v-if="discardedOpen" class="ai-intake-discarded-list">
                <li v-for="(item, idx) in intake.discarded" :key="`disc-${idx}`" class="ai-intake-discarded-item">
                  <span class="ai-intake-discarded-text">"{{ item.text }}"</span>
                  <span class="ai-intake-discarded-reason">{{ item.reason }}</span>
                </li>
              </ul>
            </Transition>
          </div>

          <div v-if="intake.drafts.length || footClearActive" class="ai-intake-foot">
            <div class="ai-intake-foot-meta">
              <span v-if="intake.drafts.length" class="ai-intake-foot-count">
                {{ footClearActive ? t('intake.replace', '替换后加入 {n} 项', { n: addCount }) : t('intake.append', '加入 {n} 项，保留原清单。', { n: addCount }) }}
              </span>
              <span v-if="footClearActive" class="ai-intake-foot-clear">
                {{ t('intake.foot.clear_first', '确认后将删除 {n} 项未完成任务', { n: currentTodoCount }) }}
              </span>
              <span v-if="intake.lastResponse?.model" class="ai-intake-foot-model">
                {{ t('intake.model_label', '模型') }} · {{ intake.lastResponse.model }}
              </span>
            </div>
            <button
              class="ai-intake-commit"
              :class="{ destructive: footClearActive }"
              :disabled="cannotCommit"
              type="button"
              @click.stop="commitAll"
            >
              <span class="ai-intake-commit-icon" aria-hidden="true"></span>
              {{ commitButtonLabel }}
            </button>
          </div>
        </div>
      </Transition>
    </Teleport>
  </div>
</template>

<script setup lang="ts">
import { businessNow } from '@/shared/clock/businessTime';
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { timeSchema, toDateKey, type PlanType } from '@plainlist/shared';
import { useDialogLayer } from '@/shared/ui/useDialogLayer';
import { useCompactLayout } from '@/shared/ui/useCompactLayout';
import { useAiIntakeStore } from '@/features/ai-intake/model/useAiIntakeStore';
import ScheduleTimeline from '@/components/plans/ScheduleTimeline.vue';
import { useAuthStore } from '@/features/auth/model/useAuthStore';
import { getAppDayClock } from '@/shared/clock/localDayClock';
import { useI18nStore } from '@/shared/i18n/useI18nStore';

const intake = useAiIntakeStore();
const auth = useAuthStore();
const i18n = useI18nStore();
const scrollListenerOptions = { passive: true, capture: true };
const scrollRemoveOptions = { capture: true };

const text = ref('');
const open = ref(false);
useDialogLayer(() => open.value, '.ai-intake-panel', closePanel);
const textareaFocused = ref(false);
const discardedOpen = ref(false);
const clearDetailOpen = ref(false);
const inputEl = ref<HTMLTextAreaElement | null>(null);
const triggerEl = ref<HTMLButtonElement | null>(null);

const cards = computed(() => intake.drafts.map((draft, index) => ({ draft, ...intake.previewRows[index] })));
const savedMessage = ref('');
const retryEl = ref<HTMLButtonElement | null>(null);
const retryKind = ref<'parse' | 'commit' | null>(null);

async function offerRetry(kind: 'parse' | 'commit') {
  if (!open.value || !intake.error) return;
  retryKind.value = kind;
  await nextTick();
  retryEl.value?.focus();
  retryEl.value?.scrollIntoView({ block: 'nearest' });
}

const sessionDateKey = ref(toDateKey(businessNow()));

function todayKey() {
  return toDateKey(businessNow());
}

function syncSessionDate() {
  const today = todayKey();
  if (sessionDateKey.value === today) {
    return;
  }

  sessionDateKey.value = today;
  savedMessage.value = '';
  retryKind.value = null;
  if (intake.loading || intake.lastResponse || text.value.trim()) {
    intake.reset();
    intake.error = intake.committing
      ? '日期已变化，请先核对昨天的提交结果。原文已保留。'
      : '日期已变化，昨天的候选和删除选择已失效。原文已保留，请重新整理。';
    discardedOpen.value = false;
    clearDetailOpen.value = false;
    return true;
  }
  return false;
}

const sourceChanged = computed(() => Boolean(intake.lastResponse) && text.value.trim() !== intake.sourceText);
const currentTodoCount = computed(() => intake.currentTodos.length);

watch(text, () => {
  if (text.value.trim() !== intake.sourceText) intake.setClearTodos(false);
});

function onToggleClear(event: Event) {
  const checked = (event.target as HTMLInputElement).checked;
  intake.setClearTodos(checked);
  clearDetailOpen.value = checked;
}

const addCount = computed(() => intake.drafts.length - (intake.keepDuplicateHabits ? 0 : intake.duplicateHabitCount));
const footClearActive = computed(() => intake.clearTodos);
const cannotCommit = computed(() => sourceChanged.value || intake.committing || intake.loading
  || (!intake.clearOnly && !addCount.value)
  || intake.previewRows.some(row => !row.slot || !row.name || row.name.length > 200));

// After edits the next action is a new submission, not a retry of the failed one.
watch([text, () => intake.drafts, footClearActive, () => intake.keepDuplicateHabits], () => {
  if (retryKind.value) {
    retryKind.value = null;
    intake.error = '';
  }
}, { flush: 'sync' });

const commitButtonLabel = computed(() => {
  if (intake.committing) return t('intake.committing', '提交中…');
  if (footClearActive.value && intake.clearOnly) {
    return t('intake.commit_clear_only', '删除 {n} 项未完成任务', { n: currentTodoCount.value });
  }
  if (footClearActive.value) {
    return t('intake.commit_clear_then_add', '删除旧任务并加入 {n} 条', { n: addCount.value });
  }
  return t('intake.commit', '一键加入今日清单');
});

const PANEL_WIDTH = 560;
const PANEL_MARGIN = 16;
const PANEL_GAP = 10;
const panelTop = ref(0);
const panelLeft = ref(0);
const isNarrowPanel = useCompactLayout();

const panelStyle = computed(() => {
  if (isNarrowPanel.value) {
    return {
      top: 'auto',
      left: '0',
      right: '0',
      bottom: 'var(--pl-keyboard-inset, 0px)',
      width: '100%',

      borderRadius: '16px 16px 0 0',
      paddingBottom: 'calc(12px + env(safe-area-inset-bottom, 0px))',
    };
  }
  return {
    top: `${panelTop.value}px`,
    left: `${panelLeft.value}px`,
    width: `${Math.min(PANEL_WIDTH, window.innerWidth - PANEL_MARGIN * 2)}px`,
  };
});

function updatePanelPosition() {
  const vw = window.innerWidth;
  if (isNarrowPanel.value) return;

  const trigger = triggerEl.value;
  if (!trigger) return;
  const rect = trigger.getBoundingClientRect();
  const width = Math.min(PANEL_WIDTH, vw - PANEL_MARGIN * 2);

  let left = rect.right - width;
  if (left < PANEL_MARGIN) left = PANEL_MARGIN;
  if (left + width > vw - PANEL_MARGIN) left = vw - PANEL_MARGIN - width;

  // Leave space for the entire scrollable preview, even when opened near
  // the bottom edge. The sticky commit button must stay inside the viewport.
  const maxHeight = Math.min(window.innerHeight * 0.78, 820);
  panelTop.value = Math.max(PANEL_MARGIN, Math.min(rect.bottom + PANEL_GAP,
    window.innerHeight - maxHeight - PANEL_MARGIN));
  panelLeft.value = left;
}

function onDocumentClick(event: MouseEvent) {
  if (!open.value) return;
  const target = event.target as Node | null;
  if (!target) return;
  const trigger = triggerEl.value;
  if (trigger && trigger.contains(target)) return;
  const panel = document.querySelector('.ai-intake-panel');
  if (panel && panel.contains(target)) return;
  open.value = false;
}

function onWindowReflow() {
  if (!open.value) return;
  updatePanelPosition();
}

const PLACEHOLDERS_DEFAULT = [
  '今早九点改 PPT；下午两点和小李 review 文献；每天背 30 个单词，晚上十点前跑步半小时。',
  '明早 7:30 晨读英语，11 点和导师对一下方案；记得每天喝 2L 水、晚上写日记。',
  '下午三五点钟答辩，答辩前两小时洗个澡；晚上7点约了吃饭，回来九十点钟写作业。',
];

function t(key: string, fallback: string, params?: Record<string, string | number>) {
  return i18n.t(key, fallback, params);
}

const placeholderPool = computed(() => i18n.L('intake.placeholders', PLACEHOLDERS_DEFAULT));

const placeholderIndex = ref(0);
const rotatingPlaceholder = computed(() => {
  const list = placeholderPool.value;
  if (!list.length) return '';
  return list[placeholderIndex.value % list.length];
});

let placeholderTimer: number | null = null;
function startRotation() {
  stopRotation();
  placeholderTimer = window.setInterval(() => {
    if (!open.value || textareaFocused.value || text.value.length > 0) return;
    placeholderIndex.value = (placeholderIndex.value + 1) % placeholderPool.value.length;
  }, 4200);
}
function stopRotation() {
  if (placeholderTimer !== null) {
    window.clearInterval(placeholderTimer);
    placeholderTimer = null;
  }
}

function toggleOpen() {
  open.value = !open.value;
  if (open.value) {
    savedMessage.value = '';
    syncSessionDate();
    nextTick(() => {
      updatePanelPosition();
      inputEl.value?.focus();
    });
  }
}

function closePanel() {
  open.value = false;
}

function clearAll() {
  text.value = '';
  intake.reset();
  discardedOpen.value = false;
  clearDetailOpen.value = false;
  nextTick(() => inputEl.value?.focus());
}

async function submit(event?: KeyboardEvent | MouseEvent) {
  if (event && 'isComposing' in event && event.isComposing) return;
  if (intake.committing || intake.loading) return;
  if (syncSessionDate()) return;
  clearDetailOpen.value = false;
  const value = text.value.trim();
  if (!value) {
    inputEl.value?.focus();
    return;
  }
  discardedOpen.value = false;
  try {
    retryKind.value = null;
    await intake.parse(value, todayKey());
  } catch {
    await offerRetry('parse');
  }
}

function onNameInput(draftId: string, event: Event) {
  const value = (event.target as HTMLInputElement).value;
  intake.updateDraft(draftId, { name: value });
}

function onTimeInput(draftId: string, event: Event) {
  const raw = (event.target as HTMLInputElement).value;
  intake.updateDraft(draftId, { time: raw });
}

function onDurationInput(draftId: string, event: Event) {
  const input = event.target as HTMLInputElement;
  const durationMinutes = !input.value && !input.validity.badInput ? null : input.valueAsNumber;
  intake.updateDraft(draftId, { durationMinutes });
}

function setType(draftId: string, type: PlanType) {
  intake.updateDraft(draftId, { type });
}

const statusCopy = computed(() => {
  const count = intake.drafts.length;
  if (!count) return '';
  return t('intake.parsed', '已整理 {count} 条，可以直接加入或继续微调。', { count });
});

async function commitAll() {
  if (intake.committing || intake.loading) return;
  if (syncSessionDate()) return;
  retryKind.value = null;
  const added = addCount.value;
  const removed = footClearActive.value ? currentTodoCount.value : 0;
  try {
    const saved = await intake.commit(({ day, expected, items }) => {
      const prompt = t(
        'intake.clear.confirm_prompt',
        '账号 {user} 将永久删除 {day} 的 {count} 项未完成任务，加入 {added} 条新计划。保留全部习惯和 {done} 项已完成任务。删除后无法恢复，确定继续？',
        { user: auth.currentUser, day, count: expected.length, added: items.length, done: intake.completedCount },
      );
      const list = expected.map(todo => todo.time + '  ' + todo.name).join('\n');
      return window.confirm(prompt + '\n\n' + list);
    });
    if (saved) {
      savedMessage.value = removed
        ? t('intake.saved_removed', '已删除 {removed} 项，加入 {added} 项', { removed, added })
        : t('intake.saved', '已加入 {added} 项', { added });
      text.value = '';
      discardedOpen.value = false;
      clearDetailOpen.value = false;
      open.value = false;
    }
  } catch {
    await offerRetry('commit');
  }
}

watch(open, (value) => {
  if (value) {
    startRotation();
  } else {
    stopRotation();
    intake.cancelParse();
  }
});

let unsubscribeDay: () => void;
onMounted(() => {
  unsubscribeDay = getAppDayClock().subscribe(syncSessionDate);
  syncSessionDate();
  if (open.value) startRotation();
  window.addEventListener('resize', onWindowReflow);
  window.addEventListener('scroll', onWindowReflow, scrollListenerOptions);
  document.addEventListener('mousedown', onDocumentClick);
  document.addEventListener('visibilitychange', syncSessionDate);
});

onUnmounted(() => {
  unsubscribeDay();
  intake.cancelParse();
  stopRotation();
  window.removeEventListener('resize', onWindowReflow);
  window.removeEventListener('scroll', onWindowReflow, scrollRemoveOptions);
  document.removeEventListener('mousedown', onDocumentClick);
  document.removeEventListener('visibilitychange', syncSessionDate);
});
</script>

<style scoped>
.ai-intake {
  position: relative;
  display: inline-flex;
  flex-direction: column;
  font-family: var(--font, 'JetBrains Mono', monospace);
}

.ai-intake-trigger {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 44px;
  padding: 8px 12px;
  border: 1px solid color-mix(in srgb, var(--mid, #888) 40%, transparent);
  border-radius: 10px;
  background: linear-gradient(180deg, color-mix(in srgb, var(--surface, #fff) 88%, var(--bg, #fafafa)), transparent);
  color: var(--muted, #666);
  cursor: pointer;
  font-family: inherit;
  font-size: 13px;
  letter-spacing: 0.02em;
  text-transform: uppercase;
  transition: color .15s, border-color .15s, background .15s;
}
.ai-intake-trigger:hover,
.ai-intake-trigger.active {
  color: var(--dark, #111);
  border-color: color-mix(in srgb, var(--dark, #111) 55%, transparent);
}
.ai-intake-trigger-icon {
  width: 16px; height: 16px;
  border: 1.5px solid currentColor;
  border-radius: 50%;
  display: inline-flex; align-items: center; justify-content: center;
}
.ai-intake-trigger-dot {
  width: 5px; height: 5px;
  border-radius: 50%;
  background: currentColor;
}
.ai-intake.busy .ai-intake-trigger-dot {
  animation: ai-intake-pulse 1s ease-in-out infinite;
}
.ai-intake-panel {
  position: fixed;
  box-sizing: border-box;
  max-height: min(78vh, 820px);
  overflow-y: auto;
  overscroll-behavior: contain;
  scroll-padding-block: 10px 86px;
  z-index: 1000;
  padding: 22px 22px 18px;
  background: var(--surface, #fff);
  border: 1px solid var(--faint, #e4e4e4);
  border-radius: 14px;
  box-shadow:
    0 28px 64px -28px rgba(0, 0, 0, 0.32),
    0 10px 24px -12px rgba(0, 0, 0, 0.16);
  color: var(--dark, #111);
  display: flex;
  flex-direction: column;
  gap: 16px;
  scrollbar-width: thin;
  font-family: var(--font, system-ui);
}
.ai-intake-panel::-webkit-scrollbar { width: 6px; }
.ai-intake-panel::-webkit-scrollbar-thumb {
  background: var(--faint, #e4e4e4);
  border-radius: 999px;
}

.ai-intake-head {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  justify-content: space-between;
}
.ai-intake-headline { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.ai-intake-kicker {
  display: inline-flex; align-items: center; gap: 6px;
  font-size: 10px; letter-spacing: .14em; text-transform: uppercase;
  color: var(--muted, #666);
}
.ai-intake-kicker-dot {
  width: 5px; height: 5px; border-radius: 50%;
  background: var(--dark, #111);
}
.ai-intake-title {
  font-size: 15px;
  font-weight: 600;
  letter-spacing: .01em;
}
.ai-intake-subtitle {
  font-size: 12px;
  line-height: 1.5;
  color: var(--muted, #666);
}
.ai-intake-close {
  background: none; border: none; cursor: pointer;
  font-size: 18px; line-height: 1;
  color: var(--muted, #666);
  padding: 2px 6px;
}
.ai-intake-close:hover { color: var(--dark, #111); }

.ai-intake-input-shell {
  position: relative;
  border: 1px solid var(--faint, #e4e4e4);
  border-radius: 10px;
  padding: 10px 12px 8px;
  background: color-mix(in srgb, var(--surface, #fff) 96%, var(--bg, #fafafa));
  transition: border-color .15s, box-shadow .15s;
}
.ai-intake-input-shell.focused {
  border-color: var(--dark, #111);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--dark, #111) 8%, transparent);
}
.ai-intake-input {
  width: 100%;
  border: none; outline: none;
  background: transparent;
  resize: vertical;
  font-family: inherit;
  font-size: 13px; line-height: 1.55;
  color: var(--dark, #111);
  min-height: 64px;
}
.ai-intake-input::placeholder { color: var(--muted, #888); }
.ai-intake-input-meta {
  display: flex; justify-content: space-between; align-items: center;
  font-size: 10px; letter-spacing: .08em; color: var(--muted, #666);
  text-transform: uppercase;
  padding-top: 6px;
}
.ai-intake-counter.over { color: #c0392b; }
.ai-intake-shimmer { display: none; }

.ai-intake-actions {
  display: flex; align-items: center; justify-content: space-between; gap: 10px;
  flex-wrap: wrap;
}
.ai-intake-status {
  font-size: 11px; color: var(--muted, #666);
  display: inline-flex; align-items: center; gap: 8px;
  flex: 1; min-width: 0;
}
.ai-intake-status-text { letter-spacing: .02em; }
.ai-intake-status-text.muted { opacity: .7; }
.ai-intake-status-err { color: #c0392b; }
.ai-intake-status-tag {
  font-size: 9px; padding: 2px 6px;
  border-radius: 999px;
  border: 1px solid var(--mid, #888);
  letter-spacing: .12em; text-transform: uppercase;
}
.ai-intake-status-tag.ai { background: var(--dark, #111); color: var(--surface, #fff); border-color: var(--dark, #111); }
.ai-intake-status-tag.fallback { color: #b8722e; border-color: #b8722e; }
.ai-intake-think { display: inline-flex; gap: 3px; }
.ai-intake-think span {
  width: 5px; height: 5px; border-radius: 50%;
  background: var(--dark, #111);
  animation: ai-intake-pulse 1.2s ease-in-out infinite;
}
.ai-intake-think span:nth-child(2) { animation-delay: .15s; }
.ai-intake-think span:nth-child(3) { animation-delay: .3s; }

.ai-intake-buttons { display: inline-flex; gap: 8px; }
.ai-intake-clear,
.ai-intake-submit {
  font-family: inherit;
  font-size: 11px; letter-spacing: .08em; text-transform: uppercase;
  padding: 8px 12px; border-radius: 8px;
  cursor: pointer;
  border: 1px solid var(--faint, #e4e4e4);
  background: var(--surface, #fff);
  color: var(--muted, #666);
  transition: all .15s;
}
.ai-intake-clear:hover:not(:disabled) { color: var(--dark, #111); border-color: var(--dark, #111); }
.ai-intake-submit {
  background: var(--dark, #111);
  color: var(--surface, #fff);
  border-color: var(--dark, #111);
  display: inline-flex; align-items: center; gap: 6px;
}
.ai-intake-submit:hover:not(:disabled) { transform: translateY(-1px); }
.ai-intake-submit:disabled,
.ai-intake-clear:disabled { opacity: .4; cursor: not-allowed; }
.ai-intake-submit-dot {
  width: 6px; height: 6px; border-radius: 50%;
  background: currentColor;
}

.ai-intake-banner {
  display: flex; gap: 10px;
  padding: 8px 10px;
  border-radius: 8px;
  font-size: 11px; line-height: 1.5;
}
.ai-intake-banner.warn {
  background: color-mix(in srgb, #b8722e 14%, var(--surface, #fff));
  color: #6e3e0d;
}
.ai-intake-banner-tag {
  font-size: 9px; letter-spacing: .12em; text-transform: uppercase;
  padding: 2px 6px; border-radius: 999px;
  border: 1px solid currentColor;
  flex-shrink: 0;
}

.ai-intake-clear-card {
  border: 1px solid color-mix(in srgb, #c0392b 45%, var(--faint, #e4e4e4));
  background: color-mix(in srgb, #c0392b 6%, var(--surface, #fff));
  border-radius: 10px;
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  transition: border-color .15s, background .15s;
}
.ai-intake-clear-card.active {
  border-color: #c0392b;
  background: color-mix(in srgb, #c0392b 12%, var(--surface, #fff));
  box-shadow: 0 0 0 1px color-mix(in srgb, #c0392b 30%, transparent);
}
.ai-intake-clear-row {
  display: flex;
  gap: 12px;
  align-items: flex-start;
  cursor: pointer;
}
.ai-intake-clear-check {
  width: 16px;
  height: 16px;
  margin-top: 3px;
  accent-color: #c0392b;
  cursor: pointer;
  flex-shrink: 0;
}
.ai-intake-clear-body {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  flex: 1;
}
.ai-intake-clear-head {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.ai-intake-clear-tag {
  font-size: 9px;
  letter-spacing: .14em;
  text-transform: uppercase;
  padding: 2px 6px;
  border-radius: 999px;
  background: #c0392b;
  color: #fff;
  flex-shrink: 0;
}
.ai-intake-clear-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--dark, #111);
  line-height: 1.4;
}
.ai-intake-clear-meta {
  font-size: 11px;
  color: var(--muted, #666);
  line-height: 1.5;
}
.ai-intake-clear-quote {
  font-size: 11px;
  font-style: italic;
  color: var(--muted, #666);
  line-height: 1.5;
  padding: 4px 8px;
  background: color-mix(in srgb, var(--surface, #fff) 70%, transparent);
  border-radius: 6px;
  border-left: 2px solid color-mix(in srgb, #c0392b 60%, transparent);
}
.ai-intake-clear-quote-mark {
  opacity: .5;
  margin: 0 1px;
}
.ai-intake-clear-reason {
  font-size: 11px;
  color: var(--muted, #666);
  line-height: 1.5;
}
.ai-intake-clear-detail-toggle {
  align-self: flex-start;
  background: none;
  border: none;
  cursor: pointer;
  padding: 2px 0;
  font-family: inherit;
  font-size: 10px;
  letter-spacing: .1em;
  text-transform: uppercase;
  color: var(--muted, #666);
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.ai-intake-clear-detail-toggle:hover { color: var(--dark, #111); }
.ai-intake-clear-detail-mark {
  width: 14px;
  height: 14px;
  border: 1px solid currentColor;
  border-radius: 4px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 10px;
}
.ai-intake-clear-detail-list {
  list-style: none;
  margin: 0;
  padding: 4px 0 0 28px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  border-top: 1px dashed color-mix(in srgb, #c0392b 30%, transparent);
  padding-top: 8px;
}
.ai-intake-clear-detail-item {
  display: flex;
  gap: 10px;
  font-size: 11px;
  color: var(--mid, #555);
  align-items: baseline;
}
.ai-intake-clear-detail-time {
  font-family: var(--mono, monospace);
  font-variant-numeric: tabular-nums;
  font-size: 10px;
  color: var(--muted, #666);
  min-width: 38px;
}
.ai-intake-clear-detail-name {
  flex: 1;
  word-break: break-word;
}

.ai-intake-brief {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}
.ai-intake-brief-block {
  font-size: 12px; line-height: 1.55;
  padding: 12px 14px;
  background: color-mix(in srgb, var(--surface, #fff) 92%, var(--bg, #fafafa));
  border: 1px solid var(--faint, #e4e4e4);
  border-radius: 10px;
  display: flex; flex-direction: column; gap: 4px;
  min-width: 0;
}
.ai-intake-brief-block.accent {
  background: var(--dark, #111);
  color: var(--surface, #fff);
  border-color: var(--dark, #111);
}
.ai-intake-brief-block.accent .ai-intake-brief-label { color: color-mix(in srgb, var(--surface, #fff) 70%, transparent); }
.ai-intake-brief-label {
  font-size: 9px; letter-spacing: .14em; text-transform: uppercase;
  color: var(--muted, #666); margin-bottom: 2px;
}
.ai-intake-brief-text { word-break: break-word; }
@media (max-width: 540px) {
  .ai-intake-brief { grid-template-columns: 1fr; }
}

.ai-intake-cards {
  display: flex; flex-direction: column; gap: 10px;
}
.ai-intake-card {
  border: 1px solid var(--faint, #e4e4e4);
  border-radius: 10px;
  padding: 12px 14px;
  background: var(--surface, #fff);
  display: flex; flex-direction: column; gap: 8px;
  animation: ai-intake-slide-in .25s ease-out both;
  animation-delay: var(--card-delay, 0ms);
  transition: border-color .15s, box-shadow .15s;
}
.ai-intake-card:hover { border-color: color-mix(in srgb, var(--dark, #111) 35%, var(--faint, #e4e4e4)); }
.ai-intake-card.prio-high {
  border-color: var(--dark, #111);
  box-shadow: 0 0 0 1px var(--dark, #111);
}
.ai-intake-card.prio-low { opacity: .85; }
.ai-intake-card-row { display: flex; align-items: center; gap: 10px; }
.ai-intake-card-row.meta { gap: 8px; flex-wrap: wrap; padding-left: 36px; }
.ai-intake-card-order {
  display: inline-flex; align-items: center; justify-content: center;
  width: 26px; height: 26px;
  border: 1px solid var(--faint, #e4e4e4);
  border-radius: 50%;
  font-family: var(--mono, monospace);
  font-size: 10px; font-weight: 600;
  color: var(--mid, #555);
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
}
.ai-intake-card.prio-high .ai-intake-card-order {
  background: var(--dark, #111);
  color: var(--surface, #fff);
  border-color: var(--dark, #111);
}
.ai-intake-card-name {
  flex: 1; min-width: 0;
  background: transparent; border: none; outline: none;
  font-family: inherit; font-size: 14px; font-weight: 500;
  color: var(--dark, #111);
  border-bottom: 1px dashed transparent;
  padding: 2px 0;
}
.ai-intake-card-name:focus { border-color: var(--faint, #e4e4e4); }
.ai-intake-card-prio {
  font-size: 9px; letter-spacing: .12em; text-transform: uppercase;
  padding: 2px 6px; border-radius: 999px;
}
.ai-intake-card-prio.high { background: #c0392b; color: #fff; }
.ai-intake-card-prio.low { background: var(--faint, #e4e4e4); color: var(--muted, #666); }
.ai-intake-card-remove {
  background: none; border: none; cursor: pointer;
  font-size: 16px; line-height: 1;
  color: var(--muted, #666);
}
.ai-intake-card-remove:hover { color: #c0392b; }

.ai-intake-card-type {
  display: inline-flex;
  border: 1px solid var(--faint, #e4e4e4);
  border-radius: 6px;
  overflow: hidden;
}
.ai-intake-card-type-btn {
  background: transparent; border: none; cursor: pointer;
  font-family: inherit;
  font-size: 10px; letter-spacing: .08em; text-transform: uppercase;
  padding: 4px 8px;
  color: var(--muted, #666);
}
.ai-intake-card-type-btn.active {
  background: var(--dark, #111); color: var(--surface, #fff);
}
.ai-intake-card-time, .ai-intake-duration {
  width: 82px;
  background: transparent;
  border: 1px solid var(--faint, #e4e4e4);
  border-radius: 6px;
  padding: 4px 8px;
  font-family: inherit; font-size: 11px;
  text-align: center;
  color: var(--dark, #111);
  font-variant-numeric: tabular-nums;
}
.ai-intake-card-time:focus { outline: none; border-color: var(--dark, #111); }
.ai-intake-card-note {
  font-size: 10px; color: var(--muted, #666);
}
.ai-intake-card-why {
  display: flex; gap: 8px;
  font-size: 11px; line-height: 1.5;
  color: var(--muted, #666);
  padding-left: 36px;
}
.ai-intake-card-why-mark { opacity: .6; flex-shrink: 0; }

.ai-intake-discarded {
  border-top: 1px dashed var(--faint, #e4e4e4);
  padding-top: 10px;
}
.ai-intake-discarded-toggle {
  background: none; border: none; cursor: pointer;
  font-family: inherit; font-size: 10px;
  letter-spacing: .1em; text-transform: uppercase;
  color: var(--muted, #666);
  display: inline-flex; align-items: center; gap: 6px;
  padding: 0;
}
.ai-intake-discarded-toggle:hover { color: var(--dark, #111); }
.ai-intake-discarded-mark {
  width: 14px; height: 14px;
  border: 1px solid currentColor;
  border-radius: 4px;
  display: inline-flex; align-items: center; justify-content: center;
  font-size: 10px;
}
.ai-intake-discarded-list {
  list-style: none; padding: 8px 0 0; margin: 0;
  display: flex; flex-direction: column; gap: 6px;
}
.ai-intake-discarded-item {
  display: flex; flex-direction: column; gap: 2px;
  font-size: 11px;
  padding: 6px 8px;
  background: color-mix(in srgb, var(--surface, #fff) 92%, var(--bg, #fafafa));
  border-radius: 6px;
}
.ai-intake-discarded-text { color: var(--muted, #666); }
.ai-intake-discarded-reason { color: var(--dark, #111); font-size: 10px; opacity: .85; }

.ai-intake-foot {
  display: flex; align-items: center; justify-content: space-between;
  gap: 10px;
  padding-top: 10px;
  border-top: 1px solid var(--faint, #e4e4e4);
  flex-wrap: wrap;
  position: sticky;
  bottom: 0;
  z-index: 2;
  margin-top: auto;
  background: var(--surface, #fff);
  padding-bottom: 2px;
}
.ai-intake-foot-meta {
  display: flex; flex-direction: column; gap: 2px;
  font-size: 10px; letter-spacing: .08em; text-transform: uppercase;
  color: var(--muted, #666);
}
.ai-intake-foot-count { color: var(--dark, #111); font-weight: 600; }
.ai-intake-foot-clear {
  color: #c0392b;
  font-weight: 600;
  letter-spacing: .06em;
}
.ai-intake-commit {
  font-family: inherit;
  font-size: 11px; letter-spacing: .08em; text-transform: uppercase;
  padding: 12px 16px; border-radius: 8px;
  cursor: pointer;
  background: var(--dark, #111);
  color: var(--surface, #fff);
  border: 1px solid var(--dark, #111);
  display: inline-flex; align-items: center; gap: 8px;
  transition: transform .15s, background .15s, border-color .15s;
  min-height: 44px;
}
.ai-intake-commit:hover:not(:disabled) { transform: translateY(-1px); }
.ai-intake-commit:disabled { opacity: .5; cursor: not-allowed; }
.ai-intake-commit.destructive {
  background: #c0392b;
  border-color: #c0392b;
}
.ai-intake-commit.destructive:hover:not(:disabled) {
  background: color-mix(in srgb, #c0392b 90%, #000);
}
.ai-intake-commit-icon {
  width: 6px; height: 6px; border-radius: 50%;
  background: currentColor;
}

@keyframes ai-intake-pulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: .35; transform: scale(.8); }
}
@keyframes ai-intake-slide-in {
  from { opacity: 0; transform: translateY(4px); }
  to { opacity: 1; transform: translateY(0); }
}

.ai-intake-pop-enter-active,
.ai-intake-pop-leave-active {
  transition: opacity .18s ease, transform .18s ease;
  transform-origin: top right;
}
.ai-intake-pop-enter-from,
.ai-intake-pop-leave-to {
  opacity: 0;
  transform: translateY(-4px) scale(.98);
}

.ai-intake-card-enter-active,
.ai-intake-card-leave-active { transition: opacity .2s, transform .2s; }
.ai-intake-card-enter-from { opacity: 0; transform: translateY(4px); }
.ai-intake-card-leave-to { opacity: 0; transform: translateY(-4px); }

.ai-intake-fold-enter-active,
.ai-intake-fold-leave-active { transition: opacity .15s, max-height .2s; overflow: hidden; }
.ai-intake-fold-enter-from,
.ai-intake-fold-leave-to { opacity: 0; max-height: 0; }
.ai-intake-fold-enter-to,
.ai-intake-fold-leave-from { max-height: 400px; }

.ai-intake-card-row.meta label { display: inline-flex; align-items: center; gap: 4px; font-size: 12px; }
.ai-intake-preview, .ai-intake-help, .ai-intake-saved { font-size: 12px; line-height: 1.6; }
.ai-intake-saved { max-width: 110px; text-align: center; }
.ai-intake-preview span, .ai-intake-preview strong { display: block; }
.ai-intake-retry { color: inherit; border: 0; background: none; text-decoration: underline; min-height: 44px; cursor: pointer; }
.ai-intake-panel > * { flex-shrink: 0; overflow-wrap: anywhere; }
.ai-intake-status { flex-wrap: wrap; }
.ai-intake-panel :focus-visible, .ai-intake-trigger:focus-visible {
  outline: 2px solid var(--dark); outline-offset: 2px;
}
@media (max-width: 760px), (pointer: coarse) and (max-width: 1024px) {
  .ai-intake-trigger-icon { display: none; }
  .ai-intake-card-row.meta, .ai-intake-card-why { padding-left: 0; }
  .ai-intake-card-type { flex-basis: 100%; }
  .ai-intake-panel {
    max-height: calc(100vh - var(--pl-keyboard-inset, 0px) - var(--safe-top, 0px) - 12px);
    max-height: min(88dvh, 720px, calc(100dvh - var(--pl-keyboard-inset, 0px) - var(--safe-top, 0px) - 12px));
    padding: 12px max(14px, var(--safe-right, 0px)) 12px max(14px, var(--safe-left, 0px));
    gap: 12px;
    scroll-padding-bottom: 12px;
  }
  .ai-intake-panel button { min-height: 44px; min-width: 44px; }
  .ai-intake-panel textarea, .ai-intake-panel input:not([type=checkbox]) { font-size: 16px; min-height: 44px; }
  .ai-intake-panel .ai-intake-shortcut { display: none; }
  .ai-intake-actions, .ai-intake-foot { align-items: stretch; flex-direction: column; }
  .ai-intake-foot { position: static; }
  .ai-intake-foot-meta, .ai-intake-status { line-height: 1.6; font-size: 12px; overflow-wrap: anywhere; }
  .ai-intake-buttons { flex-wrap: wrap; }
  .ai-intake-submit { flex: 1; justify-content: center; }
  .ai-intake-commit { justify-content: center; }
  .ai-intake-close { margin: -6px -8px 0 0; }
  .ai-intake-kicker { display: none; }
  .pl-short-viewport .ai-intake-panel {
    height: calc(var(--pl-visible-height) - var(--safe-top, 0px));
    max-height: none;
    padding-top: 4px;
    gap: 6px;
    scroll-padding-block: 4px;
  }
  .pl-short-viewport .ai-intake-head { order: -3; align-items: center; }
  .pl-short-viewport .ai-intake-subtitle { display: none; }
  .pl-short-viewport .ai-intake-input-shell { order: -2; padding-block: 4px; }
  .pl-short-viewport .ai-intake-input { display: block; height: 48px; }
  .pl-short-viewport .ai-intake-input-meta { padding-top: 0; }
  .pl-short-viewport .ai-intake-actions { order: -1; flex-direction: row; align-items: center; gap: 4px; }
  .pl-short-viewport .ai-intake-status { flex-basis: 6em; }
  .pl-short-viewport .ai-intake-buttons { flex: 1 1 228px; }

  /* Landscape IMEs can leave less than 100px, even when the layout
     viewport itself stays tall. Keep the same editor and actions in one row. */
  @media (min-width: 520px) {
    .pl-short-viewport .ai-intake-panel {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto 44px;
      align-content: start;
      align-items: center;
      column-gap: 12px;
    }
    .pl-short-viewport .ai-intake-panel > * { grid-column: 1 / -1; }
    .pl-short-viewport .ai-intake-headline { display: none; }
    .pl-short-viewport .ai-intake-head { grid-area: 1 / 3; }
    .pl-short-viewport .ai-intake-close { margin: 0; }
    .pl-short-viewport .ai-intake-input-shell {
      grid-area: 1 / 1;
      display: flex;
      align-items: center;
      gap: 8px;
      padding-inline: 8px;
    }
    .pl-short-viewport .ai-intake-input { min-width: 0; resize: none; }
    .pl-short-viewport .ai-intake-counter { white-space: nowrap; }
    .pl-short-viewport .ai-intake-actions { display: contents; }
    .pl-short-viewport .ai-intake-buttons { grid-area: 1 / 2; flex-wrap: nowrap; gap: 12px; }
    .pl-short-viewport .ai-intake-submit { flex: auto; }
    .pl-short-viewport .ai-intake-status { grid-column: 1 / -1; order: -1; }
  }
}
@media (prefers-reduced-motion: reduce) {
  .ai-intake-panel, .ai-intake-panel *, .ai-intake-trigger * {
    animation: none !important;
    transition: none !important;
  }
}
</style>
