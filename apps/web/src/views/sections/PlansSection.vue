<template>
  <section class="plans-section">
    <div class="day-primary">
      <div class="day-primary-head">
        <div class="day-primary-copy">
          <h2 class="day-primary-title">{{ t('plan.day.title', 'Today') }}</h2>
          <div v-if="todayPlans.length && todayStatus.hasData" class="day-primary-subtitle" role="status">
            {{ t('plan.day.subtitle.active', '{done} done · {remaining} left', { done: doneCount, remaining: remainCount }) }}
          </div>
        </div>
        <div class="day-tools">
          <button
            class="today-add" type="button" :aria-label="t('plan.add_btn', 'Add habit or task')"
            :aria-expanded="formOpen && addAtTop" aria-controls="today-add-form" @click="openForm(true)"
          >+</button>
          <AiIntakeDock />
        </div>
      </div>
      <div id="today-add-target"></div>

      <CheckRangeNotice :status="todayStatus" @retry="retryToday" />
      <DayScheduleAxis
        v-if="todayPlans.length && todayStatus.hasData"
        :date-key="currentDate"
        :plans="todayPlans"
        :done-map="todayDoneMap"
      />

      <div class="plan-list">
        <p v-if="plans.error" role="alert" class="apf-error">
          计划刷新失败。{{ plans.error }} <button @click="refreshPlans">重试</button>
        </p>
        <div v-if="!todayPlans.length && !plans.error" class="empty-state">
          <div class="empty-state-icon">○</div>
          <div class="empty-state-text">{{ t('plan.empty', 'No plans yet - add your first habit or task') }}</div>
        </div>
        <template v-else>
          <template v-for="(group, index) in groupedPlans" :key="index">
            <div class="plan-group-label">{{ group.label }}</div>
            <template v-for="plan in group.items" :key="plan.id">
              <!-- Edit form for this plan -->
              <div v-if="editingId === plan.id" class="plan-edit-form" :inert="editingBusy" :aria-busy="editingBusy">
                <div class="pef-row">
                  <input
                    class="apf-input pef-name"
                    v-model="editName"
                    :placeholder="t('plan.add_name_ph', 'Name')"
                    @keydown.enter="!$event.isComposing && saveEdit()"
                    @keydown.escape="cancelEdit"
                  />
                  <div class="apf-type">
                    <button class="apf-type-btn" :disabled="typeLocked && plan.type !== 'habit'" :class="{ active: editType === 'habit' }" @click="editType = 'habit'">{{ t('plan.add_habit', 'Habit') }}</button>
                    <button class="apf-type-btn" :disabled="typeLocked && plan.type !== 'todo'" :class="{ active: editType === 'todo' }" @click="editType = 'todo'">{{ t('plan.add_task', 'Task') }}</button>
                  </div>
                  <input class="apf-input apf-time" v-model="editTime" placeholder="09:00" maxlength="5" />
                </div>
                <textarea
                  class="apf-desc"
                  v-model="editDesc"
                  :placeholder="t('plan.add_desc_ph', i18n.locale === 'zh-CN' ? '描述（选填）' : 'Description (optional)')"
                  rows="2"
                ></textarea>
                <DurationMinutesField v-model="editDurationMinutes" />
                <small v-if="typeLocked" role="status">{{ typeLockMessage }}</small>
                <p v-if="editError" class="apf-error" role="alert">{{ editError }}</p>
                <div class="apf-actions">
                  <button class="apf-cancel" :disabled="editingBusy" @click="cancelEdit">{{ t('plan.add_cancel', 'Cancel') }}</button>
                  <button class="apf-save" :disabled="editingBusy" @click="saveEdit">{{ t('plan.edit_save', i18n.locale === 'zh-CN' ? '保存' : 'Save') }}</button>
                </div>
              </div>
              <!-- Normal plan row -->
              <div
                v-else
                class="plan-item"
                :class="{ 'done-item': checks.isChecked(plan.id, todayKey()) }"
                @keydown.esc="detailId = null"
              >
                <button
                  class="plan-check-btn"
                  :aria-label="t('plan.check', '打卡') + ' ' + plan.name"
                  :aria-pressed="todayStatus.hasData ? todayDoneMap[plan.id] : undefined"
                  :disabled="busy || !todayStatus.writable"
                  @click="toggleCheck(plan)"
                >
                  <span class="plan-check" :class="{ done: todayDoneMap[plan.id] }"></span>
                </button>
                <button
                  class="plan-text" :aria-expanded="detailId === plan.id"
                  :aria-controls="'plan-actions-' + plan.id" @click="toggleDetails(plan.id)"
                >
                  <span class="plan-name">{{ plan.name }}</span>
                  <span v-if="plan.description" class="plan-desc">{{ plan.description }}</span>
                  <span class="plan-meta">
                    {{ plan.type === 'habit' ? t('plan.type.habit', 'daily habit') : t('plan.type.todo', 'task') }}
                    <template v-if="plan.durationMinutes"> · {{ plan.durationMinutes }} min</template>
                  </span>
                </button>
                <span class="plan-time">{{ plan.time }}</span>
                <button
                  class="plan-more" :aria-expanded="detailId === plan.id"
                  :aria-controls="'plan-actions-' + plan.id"
                  :aria-label="t('plan.more', '更多操作') + ' ' + plan.name"
                  @click="toggleDetails(plan.id)"
                >•••</button>
                <div v-show="detailId === plan.id" :id="'plan-actions-' + plan.id" class="plan-actions">
                  <button :disabled="busy || editingBusy" @click="startEdit(plan)">{{ t('plan.edit', '编辑') }}</button>
                  <button v-if="plan.type === 'habit'" :disabled="busy" @click="stopHabit(plan)">从今天起停止</button>
                  <button class="plan-trash" :disabled="busy" @click="moveToTrash(plan)">移入回收站</button>
                </div>
                <p v-if="checkErrors[plan.id]" role="alert" class="apf-error">
                  {{ checkErrors[plan.id] }} <button :disabled="!todayStatus.writable" @click="toggleCheck(plan, true)">重试</button>
                </p>
              </div>
            </template>
          </template>
        </template>
      </div>

      <div class="plan-controls">
        <p v-if="actionError" class="apf-error" role="alert">{{ actionError }}</p>
        <p v-if="missingHistory" class="apf-error" role="alert">
          计划已恢复，打卡记录读取失败。 <button @click="reloadHistory">重试读取</button>
        </p>
        <details class="plan-archive" @toggle="toggleArchive">
          <summary>已停止的习惯与回收站</summary>
          <div v-for="plan in stopped" :key="plan.id">
            <span>{{ plan.name }} · {{ plan.stoppedFrom }} 起停止</span>
            <button :disabled="busy" @click="restore(plan, 'stopped')">撤销停止</button>
          </div>
          <p v-if="fetching" role="status">正在读取回收站…</p>
          <p v-else-if="archiveError" role="alert">{{ archiveError }} <button @click="loadArchive">重试</button></p>
          <p v-else-if="!trash.length && !stopped.length">暂无已停止或可恢复的计划。</p>
          <template v-else>
            <div v-for="plan in trash" :key="plan.id">
              <span>{{ plan.name }} · {{ new Date(plan.restoreUntil).toLocaleString() }} 前可恢复</span>
              <button :disabled="busy" @click="restore(plan, 'trash')">恢复</button>
            </div>
          </template>
        </details>
        <div class="add-plan-bar">
          <button class="add-plan-btn" :aria-expanded="formOpen && !addAtTop" aria-controls="today-add-form" @click="openForm(false)">
            <span class="apb-icon">+</span> {{ t('plan.add_btn', 'Add habit or task') }}
          </button>
        </div>
        <Teleport to="#today-add-target" :disabled="!addAtTop">
          <div id="today-add-form" class="add-plan-form" :class="{ open: formOpen }" :inert="saving || !formOpen" :aria-busy="saving">
            <div class="apf-row">
              <input ref="nameInput" class="apf-input" v-model="newName" :placeholder="t('plan.add_name_ph', 'Name')" @keydown.enter="!$event.isComposing && submitPlan()" />
              <div class="apf-type">
                <button class="apf-type-btn" :class="{ active: newType === 'habit' }" @click="newType = 'habit'">{{ t('plan.add_habit', 'Habit') }}</button>
                <button class="apf-type-btn" :class="{ active: newType === 'todo' }" @click="newType = 'todo'">{{ t('plan.add_task', 'Task') }}</button>
              </div>
              <input class="apf-input apf-time" v-model="newTime" placeholder="09:00" maxlength="5" />
            </div>
            <textarea
              class="apf-desc"
              v-model="newDesc"
              :placeholder="t('plan.add_desc_ph', i18n.locale === 'zh-CN' ? '描述（选填）' : 'Description (optional)')"
              rows="2"
            ></textarea>
            <DurationMinutesField v-model="newDurationMinutes" />
            <small v-if="sameName" role="status">
              {{ t('plan.same_name', '已存在同名计划，添加后将分别保留、独立打卡。') }}
            </small>
            <div class="apf-actions">
              <button class="apf-cancel" :disabled="saving" @click="cancelForm">{{ t('plan.add_cancel', 'Cancel') }}</button>
              <button class="apf-save" :disabled="saving" @click="submitPlan">
                {{ saving ? t('plan.add_saving', i18n.locale === 'zh-CN' ? '保存中…' : 'Saving…') : t('plan.add_save', 'Add') }}
              </button>
            </div>
            <p v-if="saveError" class="apf-error" role="alert">{{ saveError }}</p>
          </div>
        </Teleport>
      </div>
    </div>

    <aside class="day-secondary">
      <div class="day-secondary-head">
        <div class="day-secondary-copy">
          <div class="day-secondary-title">{{ t('plan.insights.title', 'Today') }}</div>
        </div>
        <div class="day-secondary-tabs">
          <button
            class="day-secondary-tab"
            :aria-pressed="secondaryView === 'overview'"
            :class="{ active: secondaryView === 'overview' }"
            @click="secondaryView = 'overview'"
          >
            {{ t('plan.insights.overview', '概览') }}
          </button>
          <button
            class="day-secondary-tab"
            :aria-pressed="secondaryView === 'review'"
            :class="{ active: secondaryView === 'review' }"
            @click="secondaryView = 'review'"
          >
            {{ t('plan.insights.review', '复盘') }}
          </button>
        </div>
      </div>

      <div v-if="secondaryView === 'overview' && todayStatus.hasData" class="day-secondary-pane day-secondary-pane-overview">
        <template v-if="todayPlans.length">
          <label class="overview-progress">
            <progress :value="doneCount" :max="todayPlans.length" :aria-label="t('plan.day.pulse', 'Today complete')" />
            {{ pct }}%
          </label>
          <div v-if="nextPlan" class="next-plan">
            <span>{{ t('plan.next', i18n.locale === 'zh-CN' ? '下一项' : 'Up next') }} · {{ nextPlan.time }}</span>
            <strong>{{ nextPlan.name }}</strong>
          </div>
          <p v-else>{{ t('plan.day.status.complete', 'All done today.') }}</p>
        </template>
        <div v-else class="day-secondary-empty">
          {{ t('plan.insights.empty', 'Create your first plan to unlock trend and review panels.') }}
        </div>
      </div>

      <DailyReviewEditor ref="diary" :active="secondaryView === 'review'" :day="currentDate" />
    </aside>
  </section>
</template>

<script setup>
import { businessNow } from '@/shared/clock/businessTime';
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'
import { createPlanSchema, isPlanVisibleOnDate, normalizePlanName, sortPlansByTime, toDateKey } from '@plainlist/shared'
import { usePlanActions } from '@/features/plans/model/usePlanActions'
import { usePlansStore } from '@/features/plans/model/usePlansStore'
import { reportLoadError } from '@/shared/api/backgroundLoad'
import CheckRangeNotice from '@/features/checks/CheckRangeNotice.vue'
import { useChecksStore } from '@/features/checks/model/useChecksStore'
import DailyReviewEditor from '@/components/reviews/DailyReviewEditor.vue'
import { getAppDayClock } from '@/shared/clock/localDayClock'
import { useI18nStore } from '@/shared/i18n/useI18nStore'
import DayScheduleAxis from '@/components/plans/DayScheduleAxis.vue'
import DurationMinutesField from '@/components/plans/DurationMinutesField.vue'
import AiIntakeDock from '@/views/sections/AiIntakeDock.vue'

const plans = usePlansStore()
const checks = useChecksStore()
const i18n = useI18nStore()
function t(key, fallback, params) { return i18n.t(key, fallback, params) }

const secondaryView = ref('overview')

const currentDate = ref(toDateKey(businessNow()))
const todayStatus = computed(() => checks.rangeStatus(currentDate.value, currentDate.value))
function retryToday() {
  void checks.fetchRange(currentDate.value, currentDate.value).catch(reportLoadError)
}

function todayKey() {
  return currentDate.value
}

const todayPlans = computed(() =>
  sortPlansByTime(plans.plans.filter((plan) => isPlanVisibleOnDate(plan, todayKey()))),
)

const todayDoneMap = computed(() => {
  const map = {}
  const day = todayKey()
  for (const plan of todayPlans.value) {
    map[plan.id] = checks.isChecked(plan.id, day)
  }
  return map
})


const GROUPS = [
  { key: 'group.morning_early', fallback: 'Morning · before 9:00', test: (hour) => hour < 9 },
  { key: 'group.morning', fallback: 'Morning · 9:00-13:00', test: (hour) => hour < 13 },
  { key: 'group.afternoon', fallback: 'Afternoon · 13:00-18:00', test: (hour) => hour < 18 },
  { key: 'group.evening', fallback: 'Evening · after 18:00', test: () => true },
]

const groupedPlans = computed(() => {
  const result = []
  let lastKey = null

  for (const plan of todayPlans.value) {
    const hour = Number.parseInt(plan.time.split(':')[0], 10)
    const group = GROUPS.find((item) => item.test(hour))
    if (!group) continue
    if (group.key !== lastKey) {
      result.push({ label: t(group.key, group.fallback), items: [] })
      lastKey = group.key
    }
    result[result.length - 1].items.push(plan)
  }

  return result
})

const {
  detailId, checkErrors, toggleCheck, toggleDetails,
  stopped, trash, archiveError, fetching, loadArchive, toggleArchive, busy,
  actionError, stopHabit, moveToTrash, restore, missingHistory, reloadHistory,
} = usePlanActions(currentDate)

async function refreshPlans() {
  try { await plans.fetch() } catch { /* The store exposes the failure. */ }
}

function validatePlan(name, type, time, description, durationMinutes) {
  const result = createPlanSchema.safeParse({ name, type, time, description, durationMinutes })
  if (result.success) return ''
  switch (result.error.issues[0].path[0]) {
    case 'name': return t('plan.invalid_name', '请输入 1 至 200 字的名称。')
    case 'description': return t('plan.invalid_description', '描述不能超过 1000 字。')
    case 'durationMinutes': return t('plan.invalid_duration', '时长应为 1 至 1440 的整数，或留空。')
    default: return t('plan.invalid_time', '请输入有效时间，例如 09:00。')
  }
}

// ─── Add form ────────────────────────────────────────────────────────────────
const formOpen = ref(false)
const addAtTop = ref(false)
const newName = ref('')
const newType = ref('habit')
const sameName = computed(() => Boolean(newName.value.trim()) && todayPlans.value.some(
  plan => plan.type === newType.value && normalizePlanName(plan.name) === normalizePlanName(newName.value),
))
const newTime = ref('')
const newDesc = ref('')
const newDurationMinutes = ref(null)
const nameInput = ref(null)
const saving = ref(false)
const saveError = ref('')

function openForm(atTop) {
  addAtTop.value = atTop
  formOpen.value = true
  nextTick(() => {
    nameInput.value?.focus({ preventScroll: true })
    nameInput.value?.scrollIntoView({ block: 'nearest' })
  })
}

function cancelForm() {
  if (saving.value) return
  formOpen.value = false
  newName.value = ''
  newTime.value = ''
  newDesc.value = ''
  newDurationMinutes.value = null
  saveError.value = ''
}

async function submitPlan() {
  const name = newName.value.trim()
  const time = newTime.value.trim() || '09:00'
  if (saving.value) return
  saveError.value = validatePlan(name, newType.value, time, newDesc.value, newDurationMinutes.value)
  if (saveError.value) {
    if (!name) nameInput.value?.focus()
    return
  }
  if (sameName.value && !window.confirm(t(
    'plan.confirm_same_name',
    '今天已有同名计划。确定另建一项并分别打卡吗？原计划和打卡记录将保留。取消可返回修改，或直接沿用原计划。',
  ))) {
    nameInput.value?.focus()
    return
  }
  saving.value = true
  saveError.value = ''
  try {
    await plans.add(
      name,
      newType.value,
      time,
      newType.value === 'todo' ? toDateKey(businessNow()) : undefined,
      newDesc.value.trim() || undefined,
      newDurationMinutes.value,
    )
    // force-close even if saving guard would block cancelForm mid-success
    saving.value = false
    formOpen.value = false
    newName.value = ''
    newTime.value = ''
    newDesc.value = ''
    newDurationMinutes.value = null
    saveError.value = ''
  } catch (error) {
    saveError.value = error instanceof Error
      ? error.message
      : t('plan.add_failed', 'Failed to save. Check network / VPN bypass.')
  } finally {
    saving.value = false
  }
}

// ─── Edit form ───────────────────────────────────────────────────────────────
const editingId = ref(null)
const editName = ref('')
const editType = ref('habit')
const editTime = ref('')
const editDesc = ref('')
const editDurationMinutes = ref(null)
const editError = ref('')
const editingBusy = ref(false)
const editedPlan = computed(() => plans.plans.find(plan => plan.id === editingId.value))
const typeLocked = computed(() => {
  const plan = editedPlan.value
  return !!plan && (plan.checkedDays > 0 || Object.values(checks.checks[plan.id] ?? {})
    .some(cell => cell.done || cell.actualMinutes != null))
})
const typeLockMessage = computed(() => t('plan.type_locked', '已有打卡或时长记录。更改类型会影响历史统计，请保留原计划并另建一项。'))

function startEdit(plan) {
  if (editingBusy.value) return
  editError.value = ''
  editingId.value = plan.id
  editName.value = plan.name
  editType.value = plan.type
  editTime.value = plan.time
  editDesc.value = plan.description ?? ''
  editDurationMinutes.value = plan.durationMinutes ?? null
}

function cancelEdit() {
  if (editingBusy.value) return
  editingId.value = null
}

async function saveEdit() {
  if (editingBusy.value) return
  if (typeLocked.value && editType.value !== editedPlan.value.type) {
    editError.value = typeLockMessage.value
    return
  }
  const name = editName.value.trim()
  const time = editTime.value.trim()
  editError.value = validatePlan(name, editType.value, time, editDesc.value, editDurationMinutes.value)
  if (editError.value) return
  editingBusy.value = true
  try {
    await plans.update(editingId.value, {
      name,
      description: editDesc.value.trim() || null,
      type: editType.value,
      time,
      durationMinutes: editDurationMinutes.value,
    })
    editingId.value = null
  } catch (error) {
    editError.value = error instanceof Error ? error.message : t('plan.edit_failed', '保存失败，请稍后重试。')
  } finally {
    editingBusy.value = false
  }
}

// ─── Stats ───────────────────────────────────────────────────────────────────
const doneCount = computed(() => todayPlans.value.filter((plan) => checks.isChecked(plan.id, todayKey())).length)
const remainCount = computed(() => todayPlans.value.length - doneCount.value)
const pct = computed(() => todayPlans.value.length ? Math.round(doneCount.value / todayPlans.value.length * 100) : 0)
const nextPlan = computed(() => todayPlans.value.find(plan => !todayDoneMap.value[plan.id]))

const diary = ref(null)
defineExpose({ finishEditing: () => diary.value?.finishEditing() })

const clock = getAppDayClock()
let unsubClock = () => {}
onMounted(() => {
  clock.start()
  currentDate.value = clock.currentKey()
  unsubClock = clock.subscribe(day => { currentDate.value = day })
})
onUnmounted(() => unsubClock())
</script>

<style scoped>
.day-primary, .day-secondary { min-width: 0; }
.plan-edit-form .apf-type-btn:disabled { cursor: default; opacity: .5; }
.day-primary-head { flex-flow: row wrap; align-items: center; gap: 8px; padding: 14px 18px; }
.day-primary-subtitle { min-width: 0; }
.day-primary-title { margin: 0; scroll-margin-top: var(--pl-header-height, 56px); }
.day-tools { display: flex; gap: 8px; align-items: center; }
.today-add {
  width: 44px;
  min-height: 44px;
  padding: 0;
  cursor: pointer;
  border-radius: 10px;
  font-size: 24px;
  border: 0;
  color: var(--bg);
  background: var(--dark);
}
#today-add-target { display: contents; }
#today-add-target .add-plan-form { margin: 0; }
.plan-list { min-height: 0; }
.day-secondary { top: calc(var(--pl-header-height, 56px) + 12px); }
.overview-progress {
  display: flex;
  align-items: center;
  gap: 12px;
  font: 14px var(--mono);
}
progress {
  flex: 1;
  min-width: 0;
  height: 12px;
  appearance: none;
  border: none;
  border-radius: 10px;
  overflow: hidden;
  background: var(--faint);
  accent-color: var(--dark);
}
progress::-webkit-progress-bar { background: var(--faint); }
progress::-webkit-progress-value { background: var(--dark); }
progress::-moz-progress-bar { background: var(--dark); }
.next-plan { display: flex; flex-direction: column; gap: 6px; overflow-wrap: anywhere; }
.next-plan span { font-size: 12px; color: var(--mid); }
.plan-controls, .plan-item, input, textarea, button {
  scroll-margin-top: calc(var(--pl-header-height, 56px) + 12px);
  scroll-margin-bottom: calc(var(--pl-keyboard-inset, 0px) + var(--safe-bottom, 0px) + 16px);
}
@media (max-width: 768px), (pointer: coarse) {
  .day-primary { gap: 12px; }
  .day-primary-head { padding: 12px; }
  .day-primary-title { font-size: 18px; }
  .day-primary-copy { gap: 3px; }
  .day-secondary { position: static; }
  .day-secondary-tab, .apf-type-btn, .apf-save, .apf-cancel, .apf-input, .add-plan-btn {
    min-height: 44px;
    min-width: 44px;
  }
  .apf-input, .apf-desc { font-size: 16px; }
  .plan-list { padding-inline: 8px; }
}

.plan-item {
  grid-template-columns: 44px minmax(0, 1fr) auto 44px;
  gap: 4px 8px;
  padding: 6px 0;
  align-items: center;
  cursor: default;
}
.plan-item button, .plan-archive button, .apf-error button {
  font: inherit;
  color: inherit;
  background: none;
  border: 0;
  cursor: pointer;
}
.plan-check-btn, .plan-more {
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
}
.plan-text, .plan-time { grid-column: auto; }
.plan-text { text-align: left; min-height: 44px; }
.plan-text span { display: block; }
.plan-text[aria-expanded="true"] span { white-space: pre-wrap; overflow-wrap: anywhere; }
.plan-actions, .plan-item .apf-error { grid-column: 1 / -1; }
.plan-actions, .plan-archive > div { display: flex; align-items: center; flex-wrap: wrap; gap: 4px; }
.plan-actions { justify-content: flex-end; }
.plan-actions button, .plan-archive button, .apf-error button {
  min-height: 44px;
  min-width: 44px;
  padding: 0 10px;
  font-size: 12px;
  border-radius: 6px;
  text-decoration: underline;
  text-underline-offset: 3px;
}
.plan-actions .plan-trash { color: #b43d30; }
.plan-archive { font-size: 12px; color: var(--mid); margin-block: 8px; overflow-wrap: anywhere; }
.plan-archive summary { cursor: pointer; padding-block: 12px; }
.plan-archive > div { justify-content: space-between; }
.plan-archive > div + div { border-top: 1px solid var(--faint); }
.plan-archive span { flex: 1; }
@media (max-width: 600px) {
  .plan-item { grid-template-columns: 44px minmax(0, 1fr) auto 44px; gap: 4px; }
}

</style>
