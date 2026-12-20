<template>
  <section ref="calendarEl" class="section">
    <div class="section-header">
      <h2 class="section-title">{{ year }}</h2>
      <div class="year-nav">
        <button class="nav-btn" :aria-label="t('calendar.prev_year', '上一年')" @click="year--">&#8592;</button>
        <button class="nav-btn" :aria-label="t('calendar.next_year', '下一年')" @click="year++">&#8594;</button>
      </div>
    </div>

    <CheckRangeNotice :status="yearStatus" @retry="fetchVisibleYear" />
    <div v-if="!compact" class="cal-grid cal-grid-desktop">
      <div v-for="monthIndex in 12" :key="monthIndex" class="cal-month">
        <div class="cal-month-name">{{ MONTHS_S[monthIndex - 1] }}</div>
        <div class="cal-weekdays">
          <div v-for="weekday in WDAYS_S" :key="weekday" class="cal-wd">{{ weekday }}</div>
        </div>
        <div class="cal-days-grid">
          <div
            v-for="emptyDay in firstDay(monthIndex - 1)"
            :key="`empty-${monthIndex}-${emptyDay}`"
            class="cal-day empty"
          />
          <button
            v-for="day in daysInMonth(monthIndex - 1)"
            :key="day"
            class="cal-day clickable"
            :class="dayClass(monthIndex - 1, day)"
            :title="dayTitle(monthIndex - 1, day)"
            :aria-current="dateKey(monthIndex - 1, day) === todayKey ? 'date' : undefined"
            type="button"
            @click="openDayPopover(monthIndex - 1, day, $event)"
          />
        </div>
      </div>
    </div>

    <div v-else class="cal-mobile-pager">
      <div class="cal-mobile-toolbar">
        <button class="nav-btn" type="button" :aria-label="t('tracker.prev_month', '上个月')" @click="shiftVisibleMonth(-1)">&#8592;</button>
        <div class="cal-mobile-label">{{ MONTHS[visibleMonth] }}</div>
        <button class="nav-btn" type="button" :aria-label="t('tracker.next_month', '下个月')" @click="shiftVisibleMonth(1)">&#8594;</button>
      </div>
      <input
        v-model.number="visibleMonth"
        class="cal-mobile-slider"
        type="range"
        min="0"
        max="11"
        step="1"
        :aria-valuetext="MONTHS[visibleMonth]"
        :aria-label="t('calendar.month_slider', '选择月份')"
      />
      <div
        class="cal-month cal-mobile-month"
        @touchstart.passive="onMonthTouchStart"
        @touchend.passive="onMonthTouchEnd"
        @touchcancel.passive="monthTouch = null"
      >
        <div class="cal-weekdays">
          <div v-for="weekday in WDAYS_S" :key="`m-${weekday}`" class="cal-wd">{{ weekday }}</div>
        </div>
        <div class="cal-days-grid">
          <div
            v-for="emptyDay in firstDay(visibleMonth)"
            :key="`mobile-empty-${visibleMonth}-${emptyDay}`"
            class="cal-day empty"
          />
          <button
            v-for="day in daysInMonth(visibleMonth)"
            :key="`mobile-${visibleMonth}-${day}`"
            class="cal-day clickable"
            :class="dayClass(visibleMonth, day)"
            :title="dayTitle(visibleMonth, day)"
            :aria-current="dateKey(visibleMonth, day) === todayKey ? 'date' : undefined"
            :aria-label="dayTitle(visibleMonth, day)"
            type="button"
            @click="openDayPopover(visibleMonth, day, $event)"
          >{{ day }}</button>
        </div>
      </div>
    </div>

    <p v-if="durationFrom > durationTo">{{ t('calendar.future_year', '点击日期安排任务，到期后可打卡。') }}</p>
    <YearHeatmap v-else-if="yearStatus.hasData" :key="year" :habits="habits"
                 :active="renderCalendar" :weeks="heatmapWeeks" :today="todayKey" />

    <DurationHoursPanel
      v-if="durationFrom <= durationTo && yearStatus.hasData"
      :active="renderCalendar"
      scope="year"
      :scope-key="durationScopeKey"
      :from="durationFrom"
      :to="durationTo"
    />

    <YearJournal :active="active" :from="durationFrom" :to="durationTo" :month-names="MONTHS" :month-names-short="MONTHS_S" />

    <Teleport to="body">
      <Transition name="day-popover-fade">
        <div
          v-if="dayPopoverOpen && dayPopover"
          class="day-popover-overlay"
          :inert="dayReviewOpen || actionMenu.open"
          @click="closeDayPopover"
        >
          <div
            class="day-popover" role="dialog" aria-modal="true" :aria-label="dayPopover.title"
            :style="popoverStyle"
            @click.stop
          >
            <div class="day-popover-head">
              <div>
                <div class="day-popover-date">{{ dayPopover.title }}</div>
                <div v-if="futureSelection" class="day-popover-meta">{{ t('calendar.upcoming', '即将到来') }}</div>
                <div v-else-if="dayStatus.hasData" class="day-popover-meta">
                  {{ dayPopover.completed }} / {{ dayPopover.total }} {{ t('tracker.done_col', 'Done') }}
                </div>
              </div>
              <div class="day-popover-actions">
                <button
                  class="day-popover-add"
                  type="button"
                  :disabled="addTaskSaving || !canAddTask"
                  @click="openAddTaskForm"
                >
                  ＋ {{ t('calendar.add_task', '添加任务') }}
                </button>
                <button
                  class="day-popover-expand"
                  type="button"
                  :title="t('calendar.expand_day', 'Expand day review')"
                  :disabled="addTaskSaving || !yearStatus.hasData"
                  @click="openDayReview"
                >
                  ↗
                </button>
                <button class="day-popover-close" type="button" :aria-label="t('calendar.review.close', '关闭')" :disabled="addTaskSaving" @click="closeDayPopover">x</button>
              </div>
            </div>

            <CheckRangeNotice v-if="!futureSelection" :status="dayStatus" @retry="fetchVisibleYear" />
            <div v-if="addTaskOpen" class="day-popover-add-form">
              <div v-if="futureSelection" class="day-popover-add-hint">{{ t('calendar.schedule.hint', '安排当天任务，到期后再打卡') }}</div>
              <div v-else class="day-popover-add-hint">{{ t('calendar.makeup.hint', '补记当天已完成的事项') }}</div>
              <p v-if="addTaskMessage" role="alert" class="day-popover-add-message">{{ addTaskMessage }}</p>
              <template v-if="addTaskConfirm">
                <p v-if="!retryCheck" class="day-popover-add-message">{{ t('calendar.makeup.confirm_complete', '当天已有同名任务尚未完成。确认将其标记为完成？不会新建第二条。') }}</p>
                <div class="day-popover-add-row">
                  <button type="button" class="day-popover-add-btn ghost" :disabled="addTaskSaving" @click="cancelAddTask">{{ t('common.back', '返回') }}</button>
                  <button type="button" class="day-popover-add-btn" :disabled="addTaskSaving || !canEditDay" @click="confirmCompleteExisting">{{ retryCheck ? t('calendar.makeup.retry_check', '重试打卡') : t('calendar.makeup.confirm', '确认标记完成') }}</button>
                </div>
              </template>
              <template v-else>
                <input
                  :disabled="addTaskSaving" v-model="addTaskName"
                  class="day-popover-add-input"
                  type="text"
                  :placeholder="futureSelection ? t('calendar.schedule.name_ph', '计划做什么') : t('calendar.makeup.name_ph', '做了什么')"
                  maxlength="200"
                />
                <textarea
                  :disabled="addTaskSaving" v-model="addTaskDesc"
                  class="day-popover-add-input"
                  rows="2"
                  maxlength="1000"
                  :placeholder="t('calendar.makeup.desc_ph', '补充说明（可选）')"
                />
                <div class="day-popover-add-row">
                  <input
                    :disabled="addTaskSaving" v-model="addTaskTime"
                    class="day-popover-add-input time"
                    type="text"
                    maxlength="5"
                    :placeholder="t('calendar.makeup.time_ph', '时间')"
                  />
                  <label v-if="!futureSelection" class="day-popover-add-check">
                    <input :disabled="addTaskSaving" v-model="addTaskDone" type="checkbox" />
                    {{ t('calendar.makeup.completed', '已完成') }}
                  </label>
                </div>
                <div class="day-popover-add-row">
                  <button type="button" class="day-popover-add-btn ghost" :disabled="addTaskSaving" @click="cancelAddTask">{{ t('plan.add_cancel', 'Cancel') }}</button>
                  <button type="button" class="day-popover-add-btn" :disabled="addTaskSaving || !canAddTask" @click="submitAddTask">
                    {{ addTaskSaving ? t('plan.add_saving', 'Saving…') : t('calendar.makeup.save', '保存') }}
                  </button>
                </div>
              </template>
            </div>

            <div v-if="dayPopover.tasks.length" class="day-popover-list">
              <div
                v-for="task in dayPopover.tasks"
                :key="task.id"
                class="day-popover-item"
                :class="{ done: task.done }"
                @pointerdown="onTaskPointerDown(task, $event)"
                @pointermove="onTaskPointerMove($event)"
                @pointerup="onTaskPointerUp"
                @pointercancel="onTaskPointerUp"
                @contextmenu.prevent="onTaskContextMenu(task, $event)"
              >
                <span class="day-popover-bullet" :class="task.type"></span>
                <div class="day-popover-copy">
                  <div class="day-popover-name">{{ task.name }}</div>
                  <div class="day-popover-type">
                    {{ task.type === 'habit' ? t('plan.type.habit', 'daily habit') : t('plan.type.todo', 'task') }}
                    <template v-if="task.actualMinutes != null">
                      · {{ task.actualMinutes }}m
                    </template>
                    <template v-else-if="task.durationMinutes != null">
                      · {{ task.durationMinutes }}m
                    </template>
                  </div>
                </div>
                <div class="day-popover-time">{{ task.time }}</div>
                <button
                  v-if="!futureSelection"
                  class="day-popover-more"
                  type="button"
                  :disabled="addTaskSaving || !canEditDay"
                  :aria-label="task.name + ' · ' + t('calendar.more', '更多操作')"
                  aria-haspopup="menu"
                  :aria-expanded="actionMenu.open && actionMenu.task?.id === task.id"
                  @pointerdown.stop
                  @click="openTaskActions(task, $event)"
                >•••</button>
              </div>
            </div>
            <div v-else-if="futureSelection || dayStatus.hasData" class="day-popover-empty">
              {{ futureSelection ? t('calendar.schedule.empty', '当天暂无安排') : t('calendar.empty_day', 'No completed items for this day') }}
            </div>
            <p v-if="dayReviewLoading" role="status">{{ t('year.journal.loading', '读取中…') }}</p>
            <p v-else-if="dayReviewFailed" role="alert">
              {{ t('year.journal.body_failed', '无法读取正文。') }}
              <button type="button" @click="readDayReview(dayPopover.dateKey)">{{ t('common.retry', '重试') }}</button>
            </p>
            <div v-else-if="dayReviewText" class="day-popover-review">
              <div class="day-popover-review-label">{{ t('review.label', '日记') }}</div>
              <div class="day-popover-review-text">{{ dayReviewText }}</div>
            </div>
          </div>
        </div>
      </Transition>
    </Teleport>
    <DayTaskActionMenu
      :key="actionMenu.sequence"
      :open="actionMenu.open"
      :saving="actionMenu.saving"
      :error="actionMenu.error"
      :x="actionMenu.x"
      :y="actionMenu.y"
      :done="actionMenu.task?.done ?? false"
      :default-minutes="actionMenuDefaultMinutes"
      @close="closeActionMenu"
      @toggle-done="onActionToggleDone"
      @edit-minutes="onActionEditMinutes"
    />
    <DayReviewOverlay
      v-if="dayReviewOpen && dayPopover"
      :review="dayPopover"
      :day-scores="dayScores"
      @close="closeDayReview"
    />
  </section>
</template>

<script setup>
import { reportLoadError } from '@/shared/api/backgroundLoad'
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useDialogLayer } from '@/shared/ui/useDialogLayer'
import { useCompactLayout } from '@/shared/ui/useCompactLayout'
import { useTodayKey } from '@/shared/clock/useTodayKey'
import { calendarWeeks, completionPctForDate, decideMakeupTodo, findTodoByNameOnDate, isPlanVisibleOnDate, resolveMakeupAfterCreate, parseDateKey, createPlanSchema } from '@plainlist/shared'
import DurationHoursPanel from '@/components/stats/DurationHoursPanel.vue'
import { yearDateRange, yearScopeKey } from '@/features/duration-stats/scopeKeys'
import { usePlansStore } from '@/features/plans/model/usePlansStore'
import CheckRangeNotice from '@/features/checks/CheckRangeNotice.vue'
import { useChecksStore } from '@/features/checks/model/useChecksStore'
import { useReviewsStore } from '@/features/reviews/model/useReviewsStore'
import { useReviewRefresh } from '@/features/reviews/model/useReviewRefresh'
import { useI18nStore } from '@/shared/i18n/useI18nStore'
import YearHeatmap from '@/components/calendar/YearHeatmap.vue'
import YearJournal from '@/components/calendar/YearJournal.vue'
import DayTaskActionMenu from '@/components/calendar/DayTaskActionMenu.vue'
import DayReviewOverlay from '@/views/sections/DayReviewOverlay.vue'

const props = defineProps({ active: { type: Boolean, default: true } })

const LONG_PRESS_MS = 500
const LONG_PRESS_MOVE_PX = 10

const plansStore = usePlansStore()
const checksStore = useChecksStore()
const reviewsStore = useReviewsStore()
const i18n = useI18nStore()

const compact = useCompactLayout()
const todayKey = useTodayKey()
const year = ref(parseDateKey(todayKey.value).getFullYear())
const visibleMonth = ref(parseDateKey(todayKey.value).getMonth())
const heatmapWeeks = computed(() => calendarWeeks(year.value))
let monthTouch = null
let longPressTimer = null
let longPressOrigin = null

const durationRange = computed(() => yearDateRange(year.value))
const durationFrom = computed(() => durationRange.value.from)
const durationTo = computed(() => durationRange.value.to > todayKey.value ? todayKey.value : durationRange.value.to)
const yearStatus = computed(() => checksStore.rangeStatus(durationFrom.value, durationTo.value))
const durationScopeKey = computed(() => yearScopeKey(year.value))

function shiftVisibleMonth(delta) {
  const next = visibleMonth.value + delta
  if (next < 0) {
    year.value -= 1
    visibleMonth.value = 11
    return
  }
  if (next > 11) {
    year.value += 1
    visibleMonth.value = 0
    return
  }
  visibleMonth.value = next
}

function onMonthTouchStart(event) {
  monthTouch = event.touches.length === 1 ? event.changedTouches[0] : null
}

function onMonthTouchEnd(event) {
  const start = monthTouch
  const end = event.changedTouches?.[0]
  monthTouch = null
  if (!start || !end || start.identifier !== end.identifier) return
  const dx = end.clientX - start.clientX
  if (Math.abs(dx) < 48 || Math.abs(dx) < Math.abs(end.clientY - start.clientY)) return
  shiftVisibleMonth(dx < 0 ? 1 : -1)
}

const dayPopoverOpen = ref(false)
const calendarEl = ref(null)
const intersects = ref(false)
const renderCalendar = computed(() => props.active !== false || intersects.value || dayPopoverOpen.value)
let visibilityObserver
onMounted(() => {
  if (!calendarEl.value || typeof IntersectionObserver === 'undefined') return
  visibilityObserver = new IntersectionObserver(([entry]) => { intersects.value = entry.isIntersecting })
  visibilityObserver.observe(calendarEl.value)
})
onUnmounted(() => visibilityObserver?.disconnect())
const dayPopover = ref(null)
const futureSelection = computed(() => dayPopover.value?.dateKey > todayKey.value)
const dayStatus = computed(() => {
  const day = dayPopover.value?.dateKey ?? todayKey.value
  return checksStore.rangeStatus(day, day)
})
const canEditDay = computed(() => !futureSelection.value && dayStatus.value.writable)
const canAddTask = computed(() => futureSelection.value || canEditDay.value)
let menuSequence = 0
const retryCheck = ref(false)
const dayReviewOpen = ref(false)
const popoverStyle = ref({})
const actionMenu = ref({
  open: false,
  x: 0,
  y: 0,
  task: null,
})

const addTaskOpen = ref(false)
const addTaskConfirm = ref(false)
const addTaskSaving = ref(false)
const addTaskDone = ref(true)
const addTaskName = ref('')
const addTaskDesc = ref('')
const addTaskTime = ref('09:00')
const addTaskMessage = ref('')
const pendingCompletePlan = ref(null)

const dayReviewFailed = ref(false)
const dayReviewLoading = ref(false)
let dayRead = 0
const dayReviewText = computed(() => {
  if (!dayPopoverOpen.value || dayReviewLoading.value || dayReviewFailed.value || futureSelection.value) return ''
  return reviewsStore.getReview(dayPopover.value.dateKey)
})

const actionMenuDefaultMinutes = computed(() => {
  const task = actionMenu.value.task
  if (!task) return null
  if (task.actualMinutes != null) return task.actualMinutes
  if (task.durationMinutes != null) return task.durationMinutes
  return null
})

const MONTHS_S_DEFAULT = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']
const MONTHS_DEFAULT = ['January','February','March','April','May','June','July','August','September','October','November','December']
const WDAYS_S_DEFAULT  = ['Su','Mo','Tu','We','Th','Fr','Sa']

const MONTHS_S = computed(() => i18n.L('MONTHS_S', MONTHS_S_DEFAULT))
const MONTHS = computed(() => i18n.L('MONTHS', MONTHS_DEFAULT))
const WDAYS_S  = computed(() => i18n.L('WDAYS_S', WDAYS_S_DEFAULT))

const habits = computed(() => plansStore.plans.filter(plan =>
  plan.type === 'habit'
  && (!plan.visibleFrom || plan.visibleFrom <= durationTo.value)
  && (!plan.stoppedFrom || plan.stoppedFrom > durationFrom.value)))

function t(key, fallback, params) {
  return i18n.t(key, fallback, params)
}

function firstDay(month) {
  return new Date(year.value, month, 1).getDay()
}

function daysInMonth(month) {
  return new Date(year.value, month + 1, 0).getDate()
}

function dateKey(month, day) {
  const mm = String(month + 1).padStart(2, '0')
  const dd = String(day).padStart(2, '0')
  return `${year.value}-${mm}-${dd}`
}

// Read individual rows in the user's original order, only for the open card.
function tasksForDate(key) {
  if (key <= todayKey.value && !checksStore.rangeStatus(key, key).hasData) {
    return { tasks: [], total: null, completed: null }
  }
  const tasks = plansStore.plans.filter(task => isPlanVisibleOnDate(task, key)).map((task) => ({
    id: task.id,
    name: task.name,
    type: task.type,
    time: task.time,
    done: checksStore.isChecked(task.id, key),
    durationMinutes: task.durationMinutes ?? null,
    actualMinutes: checksStore.getActualMinutes(task.id, key),
  }))
  return { tasks, total: tasks.length, completed: tasks.filter(task => task.done).length }
}

const scheduledByDate = computed(() => {
  const grouped = new Map()
  for (const plan of plansStore.plans) {
    if (plan.type !== 'todo' || !plan.scheduledDate) continue
    if (!grouped.has(plan.scheduledDate)) grouped.set(plan.scheduledDate, [])
    grouped.get(plan.scheduledDate).push(plan)
  }
  return grouped
})

// Cache each day separately. A single check updates its day and the matching
// habit/week, without scanning all plans on every other date.
const scoreByDay = computed(() => heatmapWeeks.value.flat().map(key => ({
  key,
  score: computed(() => {
    if (key > todayKey.value) return null
    const todos = scheduledByDate.value.get(key)
    const recurring = habits.value
    if (!todos && !recurring.length) return null
    return completionPctForDate(todos ? recurring.concat(todos) : recurring, checksStore.checks, key)
  }),
})))
const dayScores = computed(previous => {
  if (!yearStatus.value.hasData) return new Map()
  if (!renderCalendar.value) return previous ?? new Map()
  const scores = new Map()
  for (const { key, score } of scoreByDay.value) {
    if (score.value) scores.set(key, score.value)
  }
  return scores
})

function pctClass(pct) {
  if (pct === null) return 'pct-0'
  if (pct >= 100) return 'pct-100'
  if (pct >= 75)  return 'pct-75'
  if (pct >= 50)  return 'pct-50'
  if (pct >= 25)  return 'pct-25'
  return 'pct-0'
}

function dayClass(month, day) {
  const key = dateKey(month, day)
  const isToday = key === todayKey.value
  const isFuture = key > todayKey.value
  const pct = dayScores.value.get(key)?.pct ?? null
  return [
    !isFuture && !yearStatus.value.hasData ? 'unknown' : pctClass(pct),
    isToday ? 'today' : '',
    isFuture ? 'future' : '',
    isFuture && scheduledByDate.value.has(key) ? 'scheduled' : '',
  ]
}

function dayTitle(month, day) {
  const key = dateKey(month, day)
  const pct = dayScores.value.get(key)?.pct ?? null
  const empty = key <= todayKey.value && !yearStatus.value.hasData ? t('checks.unknown', '打卡记录待读取')
    : key <= todayKey.value ? t('calendar.no_tasks', '无任务')
    : scheduledByDate.value.has(key) ? t('calendar.scheduled', '已排期') : t('calendar.upcoming', 'upcoming')
  return t('calendar.day_title', '{month} {day}: {value}', {
    month: MONTHS_S.value[month],
    day,
    value: pct === null ? empty : `${pct}%`,
  })
}

function buildPopoverStyle(event) {
  const target = event.currentTarget
  if (!target) return {}
  const rect = target.getBoundingClientRect()
  const width = Math.min(360, window.innerWidth - 24)
  const left = Math.min(
    Math.max(12, rect.left + rect.width / 2 - width / 2),
    window.innerWidth - width - 12,
  )
  const estimatedHeight = 320
  const gap = 14
  const below = rect.bottom + gap
  const spaceBelow = window.innerHeight - below
  let top
  if (spaceBelow < estimatedHeight) {
    // Prefer upper third when space below is tight
    top = Math.max(16, Math.min(window.innerHeight / 3, window.innerHeight - estimatedHeight - 16))
  } else {
    top = Math.min(below, window.innerHeight - estimatedHeight - 16)
  }
  return {
    left: `${left}px`,
    top: `${Math.max(16, top)}px`,
    width: `${width}px`,
  }
}

function refreshDayPopoverTasks() {
  if (!dayPopover.value?.dateKey) return
  const key = dayPopover.value.dateKey
  if (!key.startsWith(year.value + '-')) return
  dayPopover.value = {
    ...dayPopover.value,
    ...tasksForDate(key),
  }
}

function clearLongPress() {
  if (longPressTimer != null) {
    clearTimeout(longPressTimer)
    longPressTimer = null
  }
  longPressOrigin = null
}

function openTaskActions(task, event) {
  const rect = event.currentTarget.getBoundingClientRect()
  openActionMenu(task, rect.left, rect.bottom + 4)
}

function openActionMenu(task, x, y) {
  if (!canEditDay.value || futureSelection.value || addTaskSaving.value) return
  actionMenu.value = {
    sequence: ++menuSequence,
    dateKey: dayPopover.value.dateKey,
    saving: false,
    error: '',
    open: true,
    x,
    y,
    task: { ...task },
  }
}

function closeActionMenu() {
  actionMenu.value = {
    open: false,
    x: 0,
    y: 0,
    task: null,
  }
}

function resetAddTaskForm() {
  retryCheck.value = false
  addTaskOpen.value = false
  addTaskConfirm.value = false
  addTaskSaving.value = false
  addTaskDone.value = !futureSelection.value
  addTaskName.value = ''
  addTaskDesc.value = ''
  addTaskTime.value = '09:00'
  addTaskMessage.value = ''
  pendingCompletePlan.value = null
}

function openAddTaskForm() {
  if (!canAddTask.value) return
  if (addTaskOpen.value) {
    resetAddTaskForm()
    return
  }
  addTaskOpen.value = true
  addTaskConfirm.value = false
  addTaskMessage.value = ''
  addTaskDone.value = !futureSelection.value
  if (!addTaskTime.value) addTaskTime.value = '09:00'
}

function cancelAddTask() {
  resetAddTaskForm()
}

async function confirmCompleteExisting() {
  const plan = pendingCompletePlan.value
  const key = dayPopover.value?.dateKey
  if (!plan || !key || !canEditDay.value || addTaskSaving.value) return
  addTaskSaving.value = true
  try {
    await checksStore.setCheck(Number(plan.id), key, { done: true })
    refreshDayPopoverTasks()
    resetAddTaskForm()
  } catch {
    showCheckFailure(plan, retryCheck.value)
  } finally {
    addTaskSaving.value = false
  }
}

function showCheckFailure(plan, created) {
  retryCheck.value = created
  pendingCompletePlan.value = plan
  addTaskConfirm.value = true
  addTaskMessage.value = created
    ? t('calendar.makeup.created_failed', '任务已创建，打卡失败。可以单独重试打卡。')
    : t('calendar.makeup.check_failed', '打卡失败，请重试。')
  refreshDayPopoverTasks()
}

async function submitAddTask() {
  const name = addTaskName.value.trim()
  const key = dayPopover.value?.dateKey
  const time = addTaskTime.value.trim() || '09:00'
  if (!key || !canAddTask.value || addTaskSaving.value || addTaskConfirm.value) return
  const description = addTaskDesc.value.trim() || undefined
  const draft = createPlanSchema.safeParse({ name, description, time, scheduledDate: key, type: 'todo' })
  if (!draft.success) {
    const field = draft.error.issues[0]?.path[0]
    addTaskMessage.value = field === 'time'
      ? t('calendar.makeup.invalid_time', '时间应为 00:00 至 23:59。')
      : field === 'description'
        ? t('calendar.makeup.invalid_description', '补充说明不能超过 1000 个字符。')
        : t('calendar.makeup.invalid_name', '请输入 1 至 200 个字符的任务名称。')
    return
  }
  addTaskMessage.value = ''
  const wantComplete = addTaskDone.value && !futureSelection.value
  const existing = findTodoByNameOnDate(plansStore.plans, name, key)
  const alreadyDone = existing ? checksStore.isChecked(existing.id, key) : false
  const decision = decideMakeupTodo({
    plans: plansStore.plans,
    name,
    dateKey: key,
    wantComplete,
    alreadyDone,
  })

  if (decision.action === 'already-complete') {
    addTaskMessage.value = t('calendar.makeup.already_complete', '当天已有同名任务，且已标记完成。')
    return
  }
  if (decision.action === 'exists-incomplete') {
    addTaskMessage.value = t('calendar.makeup.exists_incomplete', '当天已有同名任务（未完成）。未修改原任务。')
    return
  }
  if (decision.action === 'confirm-complete') {
    pendingCompletePlan.value = decision.plan
    addTaskConfirm.value = true
    addTaskMessage.value = ''
    return
  }

  addTaskSaving.value = true
  try {
    const beforeIds = new Set(plansStore.plans.map((plan) => plan.id))
    const created = await plansStore.add(
      name,
      'todo',
      time,
      key,
      description,
    )
    const after = resolveMakeupAfterCreate({
      existed: beforeIds.has(created.id),
      alreadyDone: checksStore.isChecked(created.id, key),
      wantComplete,
    })
    if (after.action === 'mark-complete') {
      try {
        await checksStore.setCheck(created.id, key, { done: true })
      } catch {
        showCheckFailure(created, true)
        return
      }
    } else if (after.action === 'abort-needs-confirm') {
      pendingCompletePlan.value = created
      addTaskConfirm.value = true
      return
    } else if (after.action === 'noop-already-complete') {
      addTaskMessage.value = t('calendar.makeup.already_complete', '当天已有同名任务，且已标记完成。')
      return
    } else if (after.action === 'noop-exists') {
      addTaskMessage.value = t('calendar.makeup.exists_incomplete', '当天已有同名任务（未完成）。未修改原任务。')
      return
    }
    refreshDayPopoverTasks()
    resetAddTaskForm()
  } catch {
    addTaskMessage.value = t('calendar.makeup.save_failed', '任务保存失败，请重试。')
  } finally {
    addTaskSaving.value = false
  }
}

function onTaskPointerDown(task, event) {
  // Fine pointer: right-click only. Coarse/touch: long-press.
  if (!canEditDay.value || event.pointerType === 'mouse') return
  clearLongPress()
  longPressOrigin = { x: event.clientX, y: event.clientY, task }
  longPressTimer = window.setTimeout(() => {
    if (!longPressOrigin) return
    openActionMenu(longPressOrigin.task, longPressOrigin.x, longPressOrigin.y)
    longPressTimer = null
    longPressOrigin = null
  }, LONG_PRESS_MS)
}

function onTaskPointerMove(event) {
  if (!longPressOrigin) return
  const dx = event.clientX - longPressOrigin.x
  const dy = event.clientY - longPressOrigin.y
  if ((dx * dx) + (dy * dy) > LONG_PRESS_MOVE_PX * LONG_PRESS_MOVE_PX) {
    clearLongPress()
  }
}

function onTaskPointerUp() {
  clearLongPress()
}

function onTaskContextMenu(task, event) {
  clearLongPress()
  openActionMenu(task, event.clientX, event.clientY)
}

function onActionToggleDone() {
  return saveMenuAction({ done: !actionMenu.value.task?.done })
}

function onActionEditMinutes(minutes) {
  return saveMenuAction({ done: true, actualMinutes: minutes })
}

async function saveMenuAction(change) {
  const menu = actionMenu.value
  const { task, dateKey, sequence } = menu
  if (!menu.open || menu.saving || !task || !canEditDay.value || futureSelection.value
    || dateKey !== dayPopover.value?.dateKey) return
  const stillOpen = () => actionMenu.value.sequence === sequence
    && actionMenu.value.task?.id === task.id && dayPopover.value?.dateKey === dateKey
  menu.saving = true
  menu.error = ''
  try {
    await checksStore.setCheck(Number(task.id), dateKey, change)
    if (stillOpen()) closeActionMenu()
  } catch {
    if (stillOpen()) menu.error = t('calendar.action.failed', '未能保存打卡，请重试。')
  } finally {
    menu.saving = false
    if (dayPopoverOpen.value && dayPopover.value?.dateKey === dateKey) refreshDayPopoverTasks()
  }
}

function openDayPopover(month, day, event) {
  closeActionMenu()
  resetAddTaskForm()
  const key = dateKey(month, day)
  dayPopover.value = {
    title: t('calendar.popover_title', '{month} {day}, {year}', {
      month: MONTHS.value[month],
      day,
      year: year.value,
    }),
    dateKey: key,
    ...tasksForDate(key),
  }
  popoverStyle.value = buildPopoverStyle(event)
  dayPopoverOpen.value = true
  dayReviewFailed.value = false
  dayReviewLoading.value = false
  if (!futureSelection.value) void readDayReview(key)
}

useReviewRefresh(() => {
  if (dayPopoverOpen.value && !futureSelection.value) void readDayReview(dayPopover.value.dateKey)
})

async function readDayReview(day) {
  const request = ++dayRead
  dayReviewFailed.value = false
  dayReviewLoading.value = true
  try {
    await reviewsStore.ensureReview(day)
  } catch {
    if (request === dayRead) dayReviewFailed.value = true
  } finally {
    if (request === dayRead) dayReviewLoading.value = false
  }
}

function closeDayPopover() {
  if (addTaskSaving.value) return
  closeActionMenu()
  clearLongPress()
  resetAddTaskForm()
  dayRead++
  dayPopoverOpen.value = false
}

function openDayReview() {
  if (yearStatus.value.hasData) dayReviewOpen.value = true
}

function closeDayReview() {
  dayReviewOpen.value = false
}

async function fetchVisibleYear() {
  const from = durationFrom.value
  const to = durationTo.value
  if (from > to) return
  await checksStore.fetchRange(from, to).catch(reportLoadError)
}

// A foreground read or a retry in a different section can refresh the open
// card too. Keep form fields and the currently edited menu intact.
watch([() => dayStatus.value.updatedAt, () => dayStatus.value.state, () => plansStore.plans], () => {
  if (dayPopoverOpen.value) refreshDayPopoverTasks()
})

watch(todayKey, (current, previous) => {
  const prior = parseDateKey(previous)
  const now = parseDateKey(current)
  if (year.value === prior.getFullYear() && visibleMonth.value === prior.getMonth() && !addTaskOpen.value) {
    year.value = now.getFullYear()
    visibleMonth.value = now.getMonth()
  }
})

watch([durationFrom, durationTo], fetchVisibleYear)
watch(year, () => {
  closeDayPopover()
  closeDayReview()
})

useDialogLayer(() => dayPopoverOpen.value, '.day-popover', () => {
  if (addTaskSaving.value) return
  if (addTaskOpen.value) cancelAddTask()
  else closeDayPopover()
})
onMounted(fetchVisibleYear)
onUnmounted(clearLongPress)
</script>

<style scoped>
.section {
  /* Keep global top padding so sticky nav does not cover the title */
  padding-left: calc(20px + var(--safe-left, 0px));
  padding-right: calc(20px + var(--safe-right, 0px));
  padding-bottom: 2rem;
  justify-content: flex-start;
}
.section-header { display: flex; align-items: center; gap: 1rem; margin-bottom: 1.5rem; }
.section-title { font-size: 1.4rem; font-weight: 700; margin: 0; }
.year-nav { display: flex; gap: .4rem; }
.nav-btn { background: none; border: 1px solid var(--faint); border-radius: 4px; padding: .2rem .6rem; cursor: pointer; font-size: .9rem; color: var(--mid); }
.nav-btn:hover { background: var(--faint); }

.cal-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 1.2rem; }
.cal-mobile-pager { display: block; }
.cal-mobile-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 10px;
}
.cal-mobile-label {
  flex: 1;
  text-align: center;
  font-family: var(--mono);
  font-size: 15px;
  font-weight: 700;
  letter-spacing: -.02em;
  color: var(--dark);
}
.cal-mobile-slider {
  width: 100%;
  margin: 0 0 14px;
  accent-color: var(--dark);
}
.cal-mobile-month .cal-days-grid { gap: 3px; }
.cal-mobile-month .cal-wd { color: var(--mid); font-size: 12px; padding: 6px 0; }
.cal-mobile-month .cal-day {
  min-width: 0;
  min-height: 44px;
  width: 100%;
  aspect-ratio: auto;
  padding: 0;
  font: 500 14px/1 var(--mono);
  border-radius: 6px;
  color: var(--dark);
}
.cal-mobile-month .cal-day:is(.pct-75, .pct-100) { color: var(--bg); }
.cal-mobile-month .cal-day.today { font-weight: 800; outline-offset: 0; }
.cal-mobile-month .cal-day.clickable:hover { transform: none; }
.cal-mobile-slider { min-height: 44px; }
.cal-month-name { font-size: .75rem; font-weight: 600; text-transform: uppercase; letter-spacing: .05em; margin-bottom: .4rem; color: var(--muted); }
.cal-weekdays { display: grid; grid-template-columns: repeat(7, 1fr); gap: 2px; margin-bottom: 2px; }
.cal-wd { font-size: .6rem; text-align: center; color: var(--faint); }
.cal-days-grid { display: grid; grid-template-columns: repeat(7, 1fr); gap: 2px; }
.cal-day {
  aspect-ratio: 1;
  border-radius: 2px;
  background: var(--faint);
  border: 1px solid color-mix(in srgb, var(--faint) 65%, var(--dark));
}
.cal-day.clickable { cursor: pointer; transition: transform .1s, box-shadow .15s, outline-color .15s; }
.cal-day.clickable:hover { transform: scale(1.14); z-index: 1; box-shadow: 0 10px 22px rgba(17,17,17,.14); }
.cal-day.empty { background: transparent; border-color: transparent; }
.cal-day.future {
  background: color-mix(in srgb, var(--faint2) 72%, transparent);
  border: 1px dashed color-mix(in srgb, var(--faint) 58%, var(--dark));
}
.cal-day.future.scheduled { border: 2px solid var(--mid); }
.cal-day.today { outline: 2px solid var(--dark); outline-offset: 1px; }
.cal-day.pct-0   {
  background: color-mix(in srgb, var(--faint2) 82%, transparent);
  border-color: color-mix(in srgb, var(--faint) 52%, var(--dark));
}
.cal-day.unknown { background: transparent; border: 1px dashed var(--muted); }
.cal-day.pct-25  { background: var(--faint); }
.cal-day.pct-50  { background: var(--muted); }
.cal-day.pct-75  { background: var(--mid); }
.cal-day.pct-100 { background: var(--dark); }

.day-popover-overlay {
  position: fixed;
  inset: 0;
  z-index: 9999;
}

.day-popover {
  position: fixed;
  max-height: min(320px, calc(100vh - 32px));
  padding: 16px;
  border: 1px solid var(--faint);
  border-radius: 16px;
  background: color-mix(in srgb, var(--surface) 92%, transparent);
  box-shadow: 0 20px 54px rgba(17,17,17,.12);
  backdrop-filter: blur(14px);
  overflow: auto;
  overscroll-behavior: contain;
}

.day-popover-fade-enter-active,
.day-popover-fade-leave-active {
  transition: opacity .18s ease, transform .18s ease;
}

.day-popover-fade-enter-from,
.day-popover-fade-leave-to {
  opacity: 0;
  transform: translateY(-6px);
}

.day-popover-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 14px;
}

.day-popover-actions {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  justify-content: flex-end;
}

.day-popover-add {
  padding: 6px 10px;
  border: 1px solid var(--faint);
  border-radius: 999px;
  background: var(--surface);
  color: var(--dark);
  cursor: pointer;
  font-family: var(--mono);
  font-size: 11px;
  letter-spacing: 0.02em;
  white-space: nowrap;
}

.day-popover-add:hover {
  border-color: var(--dark);
}

.day-popover-add-form {
  margin-bottom: 12px;
  padding: 10px;
  border: 1px solid var(--faint);
  border-radius: 12px;
  background: color-mix(in srgb, var(--surface) 92%, var(--bg));
}

.day-popover-add-hint {
  margin-bottom: 8px;
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.06em;
  color: var(--muted);
}

.day-popover-add-message {
  margin: 0 0 8px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--dark);
}

.day-popover-add-input {
  display: block;
  width: 100%;
  margin-bottom: 8px;
  padding: 8px 10px;
  border: 1px solid var(--faint);
  border-radius: 8px;
  background: color-mix(in srgb, var(--surface) 96%, var(--bg));
  color: var(--dark);
  font-family: var(--mono);
  font-size: 13px;
  outline: none;
}

.day-popover-add-input.time {
  width: 88px;
  margin-bottom: 0;
}

.day-popover-add-row {
  display: flex;
  gap: 8px;
  align-items: center;
  margin-bottom: 8px;
}

.day-popover-add-check {
  display: inline-flex;
  gap: 6px;
  align-items: center;
  font-size: 12px;
  color: var(--mid);
}

.day-popover-add-btn {
  flex: 1;
  padding: 8px 10px;
  border: 1px solid var(--dark);
  border-radius: 8px;
  background: var(--dark);
  color: var(--bg);
  font-family: var(--mono);
  font-size: 11px;
  cursor: pointer;
}

.day-popover-add-btn.ghost {
  border-color: var(--faint);
  background: transparent;
  color: var(--mid);
}

.day-popover-date {
  font-family: var(--mono);
  font-size: 15px;
  font-weight: 700;
  letter-spacing: -.02em;
  color: var(--dark);
}

.day-popover-meta {
  margin-top: 4px;
  font-size: 10px;
  letter-spacing: .08em;
  text-transform: uppercase;
  color: var(--muted);
}

.day-popover-close,
.day-popover-expand {
  width: 28px;
  height: 28px;
  border: 1px solid var(--faint);
  border-radius: 50%;
  background: var(--surface);
  color: var(--mid);
  cursor: pointer;
  font-family: var(--mono);
}

.day-popover-close:hover,
.day-popover-expand:hover {
  background: var(--dark);
  color: var(--bg);
}

.day-popover-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 230px;
  overflow: auto;
  padding-right: 2px;
}

.day-popover-item {
  display: grid;
  grid-template-columns: 8px minmax(0, 1fr) auto auto;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--faint2);
  border-radius: 12px;
  background: color-mix(in srgb, var(--surface) 94%, var(--bg));
  user-select: none;
  touch-action: manipulation;
  cursor: context-menu;
}

.day-popover-item.done {
  border-color: color-mix(in srgb, var(--dark) 24%, var(--faint));
  background: color-mix(in srgb, var(--surface) 84%, var(--dark) 5%);
}

.day-popover-bullet {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--muted);
}

.day-popover-bullet.habit { background: var(--dark); }
.day-popover-bullet.todo { background: var(--mid); }

.day-popover-copy {
  min-width: 0;
}

.day-popover-more {
  min-width: 44px;
  min-height: 44px;
  background: transparent;
  border: 1px solid var(--faint);
  border-radius: 8px;
  color: var(--dark);
  cursor: pointer;
}
.day-popover-name {
  font-size: 12px;
  font-weight: 600;
  color: var(--dark);
  white-space: normal;
  overflow-wrap: anywhere;
}

.day-popover-type {
  margin-top: 3px;
  font-size: 10px;
  color: var(--muted);
  font-family: var(--mono);
  letter-spacing: .05em;
}

.day-popover-time {
  font-size: 10px;
  color: var(--muted);
  font-family: var(--mono);
  letter-spacing: .05em;
}

.day-popover-empty {
  padding: 18px 4px 4px;
  font-size: 12px;
  color: var(--muted);
}

.day-popover-review {
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px solid var(--faint2);
}

.day-popover-review-label {
  font-size: 10px;
  letter-spacing: .1em;
  text-transform: uppercase;
  color: var(--muted);
  margin-bottom: 6px;
  font-family: var(--mono);
}

.day-popover-review-text {
  font-size: 12px;
  color: var(--mid);
  line-height: 1.7;
  white-space: pre-wrap;
  word-break: break-word;
}

@media (max-width: 760px), (pointer: coarse) and (max-width: 1024px) {
  .nav-btn, .day-popover button, .day-popover-add-check { min-height: 44px; min-width: 44px; }
  .day-popover-head { flex-wrap: wrap; }
  .day-popover-item { padding: 6px; gap: 6px; }
  .day-popover-add-input { font-size: 16px; min-height: 44px; }
  .day-popover-name { font-size: 14px; }
  .day-popover {
    left: 12px !important;
    right: 12px !important;
    width: auto !important;
    top: calc(12px + var(--safe-top, 0px)) !important;
    bottom: auto !important;
    max-height: calc(100vh - 24px - var(--safe-top, 0px) - var(--safe-bottom, 0px) - var(--pl-keyboard-inset, 0px));
    max-height: calc(100dvh - 24px - var(--safe-top, 0px) - var(--safe-bottom, 0px) - var(--pl-keyboard-inset, 0px));
    overflow: auto;
  }
  .day-popover-list {
    max-height: none;
  }
}
</style>
