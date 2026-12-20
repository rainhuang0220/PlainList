<template>
  <section class="tracker-section">
    <div class="s3-nav">
      <button class="s3-btn" :aria-label="t('tracker.prev_month', '上个月')" @click="prevMonth">&#8249;</button>
      <span class="s3-month-label">{{ monthLabel }}</span>
      <button class="s3-btn" :aria-label="t('tracker.next_month', '下个月')" @click="nextMonth">&#8250;</button>
      <button class="s3-btn s3-today-btn" @click="goToday">{{ t('tracker.today', 'Today') }}</button>
    </div>
    <div v-if="!compact" class="tracker-task-date-hint">{{ t('tracker.task_date_hint', '点击表头日期查看其他天的任务') }}</div>

    <CheckRangeNotice :status="monthStatus" @retry="loadMonth" />
    <p v-if="checkError" role="alert">{{ checkError }}</p>
    <div v-if="!plans.plans.length" class="empty-state">
      <div class="empty-state-text">{{ t('tracker.empty', 'Add plans in the Day section to start tracking') }}</div>
    </div>

    <template v-else-if="monthStatus.hasData">
      <div v-if="!compact" class="tracker-table-wrap tracker-desktop">
        <table class="tracker-table">
          <thead>
            <tr class="tr-week">
              <th class="th-name col-name">{{ t('tracker.task_habit', 'Task / Habit') }}</th>
              <th
                v-for="(wk, wi) in weeks"
                :key="'wk' + wi"
                :colspan="7"
                :class="weekHasToday(wk) ? 'th-week-today' : ''"
              >{{ t('tracker.week_prefix', 'Week') }} {{ wi + 1 }}</th>
              <th class="th-pct col-pct">%</th>
            </tr>
            <tr class="tr-day">
              <th class="th-name col-name">{{ shortMonthLabel }}</th>
              <template v-for="(wk, wi) in weeks" :key="'wkd' + wi">
                <th
                  v-for="(cell, wd) in wk"
                  :key="'d' + wi + '-' + wd"
                  class="col-day"
                  :class="[
                    cell && dateKey(cell.year, cell.month, cell.day) === tKey ? 'th-today-day' : '',
                    cell && isSelectedTaskDate(cell) ? 'th-selected-day' : '',
                    cell ? 'th-selectable-day' : '',
                  ]"
                  scope="col"
                >
                  <button v-if="cell" class="tracker-heading" type="button"
                          :aria-label="dateKey(cell.year, cell.month, cell.day)"
                          :aria-current="dateKey(cell.year, cell.month, cell.day) === tKey ? 'date' : undefined"
                          :aria-pressed="isSelectedTaskDate(cell)"
                          @click="selectTaskDate(cell)">
                    <span class="col-day-wd">{{ weekDayHeaders[wd] }}</span>
                    <span class="col-day-num">{{ cell.day }}</span>
                  </button>
                  <span v-else aria-hidden="true">{{ weekDayHeaders[wd] }}</span>
                </th>
              </template>
              <th class="th-pct col-pct">{{ t('tracker.done_col', 'Done') }}</th>
            </tr>
          </thead>
          <tbody>
            <template v-for="group in groups" :key="group.label">
              <tr class="tr-group-sep">
                <td class="td-name-group" :colspan="1 + weeks.length * 7 + 1">{{ group.label }}</td>
              </tr>
              <tr v-if="!group.items.length && group.emptyLabel" class="tr-group-empty">
                <td class="td-group-empty" :colspan="1 + weeks.length * 7 + 1">{{ group.emptyLabel }}</td>
              </tr>
              <tr v-for="plan in group.items" :key="plan.rowKey" class="tr-habit-row">
                <td class="td-name col-name">
                  <div class="td-name-inner">
                    <div :class="['td-type-dot', plan.type]"></div>
                    <div class="td-plan-name" :title="plan.name">{{ plan.name }}</div>
                  </div>
                </td>
                <template v-for="(wk, wi) in weeks" :key="'row' + plan.rowKey + 'wk' + wi">
                  <td
                    v-for="(cell, wd) in wk"
                    :key="'row' + plan.rowKey + 'd' + wi + '-' + wd"
                    class="td-check col-day"
                    :class="[
                      wd === 6 && wi !== weeks.length - 1 ? 'tc-week-sep' : '',
                      !cell ? 'tc-empty' : '',
                      cell && isFuture(cell) ? 'tc-future-col' : '',
                      cell && dateKey(cell.year, cell.month, cell.day) === tKey ? 'tc-today-col' : '',
                      cell && isSelectedTaskDate(cell) ? 'tc-selected-col' : '',
                    ]"
                  >
                    <span v-if="!cell" class="chk-box chk-empty"></span>
                    <span v-else-if="!cellPlanId(plan, cell)" class="chk-box chk-na"></span>
                    <span v-else-if="isFuture(cell)" class="chk-box chk-future"></span>
                    <button
                      v-else
                      type="button"
                      :disabled="!monthStatus.writable"
                      :aria-pressed="isCellChecked(plan, cell)"
                      :aria-label="plan.name + ' ' + dateKey(cell.year, cell.month, cell.day)"
                      class="chk-box"
                      :class="isCellChecked(plan, cell) ? 'chk-done' : ''"
                      @click.stop="toggleCell(plan, cell)"
                    ></button>
                  </td>
                </template>
                <td class="td-pct col-pct">{{ planPct(plan) }}</td>
              </tr>
            </template>
          </tbody>
        </table>
      </div>

      <div v-else class="tracker-by-day">
        <div ref="picker" class="tracker-day-picker" role="group" :aria-label="monthLabel">
          <button
            v-for="(key, index) in monthKeys" :key="key"
            type="button" :data-date="key"
            :aria-label="key" :aria-current="key === tKey ? 'date' : undefined"
            :aria-pressed="key === selectedTaskDateKey"
            @click="selectedTaskDateKey = key"
          >
            <span>{{ weekDayHeaders[(firstWeekday + index) % 7] }}</span>
            <strong>{{ index + 1 }}</strong>
          </button>
        </div>
        <div class="tracker-day-summary" aria-live="polite">
          <strong>{{ formatTaskDateLabel(selectedTaskDateKey) }}</strong>
          <span>{{ selectedTaskDateKey > tKey ? t('calendar.upcoming', '即将到来') : t('tracker.done_col', '完成') }}</span>
        </div>
        <div v-for="group in dayGroups" :key="group.label" class="tracker-day-group"
             role="group" :aria-label="group.label">
          <h3>{{ group.label }}</h3>
          <p v-if="!group.items.length">{{ group.emptyLabel }}</p>
          <div v-for="plan in group.items" :key="plan.rowKey" class="tracker-day-row">
            <span class="tracker-day-name">
              {{ plan.name }}
              <small>{{ plan.time }} · {{ monthLabel }} {{ planPct(plan) }}</small>
            </span>
            <button
              class="tracker-day-check" type="button"
              :aria-label="plan.name + ' ' + selectedTaskDateKey"
              :aria-pressed="isCellChecked(plan, selectedCell)"
              :disabled="isFuture(selectedCell) || !monthStatus.writable"
              @click="toggleCell(plan, selectedCell)"
            ><span aria-hidden="true" class="chk-box" :class="{ 'chk-done': isCellChecked(plan, selectedCell), 'chk-future': isFuture(selectedCell) }"></span></button>
          </div>
        </div>
      </div>

      <div class="tracker-summary">
        <div v-for="item in summary" :key="item.lbl" class="tsumm-item">
          <div class="tsumm-val">{{ item.val }}</div>
          <div class="tsumm-lbl">{{ item.lbl }}</div>
        </div>
      </div>

      <DurationHoursPanel
        v-if="durationFrom <= durationTo"
        scope="month"
        :scope-key="durationScopeKey"
        :from="durationFrom"
        :to="durationTo"
      />
    </template>
  </section>
</template>

<script setup>
import { reportLoadError } from '@/shared/api/backgroundLoad'
import { computed, onMounted, ref, watch } from 'vue'
import { getMonthRange, isPlanVisibleOnDate, parseDateKey, periodProgress } from '@plainlist/shared'
import { useCompactLayout } from '@/shared/ui/useCompactLayout'
import { useTodayKey } from '@/shared/clock/useTodayKey'
import DurationHoursPanel from '@/components/stats/DurationHoursPanel.vue'
import { monthScopeKey } from '@/features/duration-stats/scopeKeys'
import { usePlansStore } from '@/features/plans/model/usePlansStore'
import CheckRangeNotice from '@/features/checks/CheckRangeNotice.vue'
import { useChecksStore } from '@/features/checks/model/useChecksStore'
import { useI18nStore } from '@/shared/i18n/useI18nStore'

const compact = useCompactLayout()
const picker = ref(null)
const plans = usePlansStore()
const checks = useChecksStore()
const i18n = useI18nStore()
function t(key, fallback, params) { return i18n.t(key, fallback, params) }

const tKey = useTodayKey()
const now = parseDateKey(tKey.value)
const checkError = ref('')
const trackerYear = ref(now.getFullYear())
const trackerMonth = ref(now.getMonth())
const selectedTaskDateKey = ref(tKey.value)

const durationRange = computed(() => getMonthRange(trackerYear.value, trackerMonth.value))
const durationFrom = computed(() => durationRange.value.from)
const durationTo = computed(() => durationRange.value.to < tKey.value ? durationRange.value.to : tKey.value)
const monthStatus = computed(() => checks.rangeStatus(durationFrom.value, durationTo.value))
const durationScopeKey = computed(() => monthScopeKey(trackerYear.value, trackerMonth.value))

const MONTHS_DEFAULT = ['January','February','March','April','May','June','July','August','September','October','November','December']
const MONTHS_SHORT_DEFAULT = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']
const WDAYS_M_DEFAULT = ['Mo','Tu','We','Th','Fr','Sa','Su']

function dateKey(year, month, day) {
  return `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

function isFuture(cell) {
  return dateKey(cell.year, cell.month, cell.day) > tKey.value
}

function defaultTaskDateForMonth(year, month) {
  const { from, to } = getMonthRange(year, month)
  if (tKey.value < from) return from
  return tKey.value > to ? to : tKey.value
}

function formatTaskDateLabel(dateKeyValue) {
  const [, month, day] = dateKeyValue.split('-').map(Number)
  if (i18n.locale === 'zh-CN') {
    return `${month}月${day}日`
  }
  return `${monthNamesShort.value[month - 1]} ${day}`
}

function selectTaskDate(cell) {
  if (!cell) return
  selectedTaskDateKey.value = dateKey(cell.year, cell.month, cell.day)
}

function isSelectedTaskDate(cell) {
  if (!cell) return false
  return dateKey(cell.year, cell.month, cell.day) === selectedTaskDateKey.value
}

function getMonthWeeks(year, month) {
  const firstDow = (new Date(year, month, 1).getDay() + 6) % 7
  const daysInMon = new Date(year, month + 1, 0).getDate()
  const result = []
  let day = 1 - firstDow

  while (day <= daysInMon) {
    const week = []
    for (let wd = 0; wd < 7; wd += 1) {
      week.push((day >= 1 && day <= daysInMon) ? { year, month, day } : null)
      day += 1
    }
    result.push(week)
  }

  return result
}

const monthNames = computed(() => i18n.L('MONTHS', MONTHS_DEFAULT))
const monthNamesShort = computed(() => i18n.L('MONTHS_S', MONTHS_SHORT_DEFAULT))
const weekDayHeaders = computed(() => i18n.L('WDAYS_M', WDAYS_M_DEFAULT))

const weeks = computed(() => getMonthWeeks(trackerYear.value, trackerMonth.value))

const monthLabel = computed(() => (
  i18n.locale === 'zh-CN'
    ? `${trackerYear.value}年${trackerMonth.value + 1}月`
    : `${monthNames.value[trackerMonth.value]} ${trackerYear.value}`
))

const shortMonthLabel = computed(() => (
  i18n.locale === 'zh-CN'
    ? `${trackerYear.value}年${trackerMonth.value + 1}月`
    : `${monthNamesShort.value[trackerMonth.value]} ${trackerYear.value}`
))

/**
 * Rows for the monthly grid. Habits are one row each (checkable every day).
 * Todos are shown for the selected day only (default today); click a date in
 * the header to view or check off tasks from another day.
 */
const monthKeys = computed(() => weeks.value.flat()
  .filter(Boolean)
  .map(cell => dateKey(cell.year, cell.month, cell.day)))
const monthProgress = computed(() => periodProgress(plans.plans, checks.checks, monthKeys.value, tKey.value))
const planPercents = computed(() => new Map(monthProgress.value.scores.map(row => [row.plan.id, row.pct])))

const groups = computed(() => {
  const habits = plans.plans
    .filter(plan => plan.type === 'habit' && monthKeys.value.some(key => isPlanVisibleOnDate(plan, key)))
    .map(plan => ({ ...plan, rowKey: 'habit-' + plan.id }))
  const selectedDate = selectedTaskDateKey.value
  const tasks = plans.plans
    .filter(plan => plan.type === 'todo' && isPlanVisibleOnDate(plan, selectedDate))
    .map(plan => ({ ...plan, rowKey: 'todo-' + plan.id }))

  return [
    { label: t('tracker.group.habits', 'Habits · daily recurring'), items: habits },
    {
      label: t('tracker.group.tasks', 'Tasks · {date}', { date: formatTaskDateLabel(selectedDate) }),
      items: tasks,
      emptyLabel: t('tracker.group.tasks_empty', '这一天没有任务'),
    },
  ]
})

function cellPlanId(plan, cell) {
  if (!cell) return null
  const day = dateKey(cell.year, cell.month, cell.day)
  return isPlanVisibleOnDate(plan, day) ? plan.id : null
}

function isCellChecked(row, cell) {
  const planId = cellPlanId(row, cell)
  return planId != null && checks.isChecked(planId, dateKey(cell.year, cell.month, cell.day))
}

async function toggleCell(row, cell) {
  const planId = cellPlanId(row, cell)
  if (planId == null || isFuture(cell) || !monthStatus.value.writable) return
  const key = dateKey(cell.year, cell.month, cell.day)
  checkError.value = ''
  try {
    await checks.toggle(planId, key)
  } catch (error) {
    if (error?.name !== 'AbortError') checkError.value = key + ' · ' + row.name + ' 打卡未保存，请重试。'
  }
}

function weekHasToday(wk) {
  const key = tKey.value
  return wk.some((cell) => cell && dateKey(cell.year, cell.month, cell.day) === key)
}

function planPct(row) {
  if (!monthStatus.value.hasData) return '—'
  const pct = planPercents.value.get(row.id)
  return pct == null ? '—' : pct + '%'
}

const selectedCell = computed(() => {
  const date = parseDateKey(selectedTaskDateKey.value)
  return { year: date.getFullYear(), month: date.getMonth(), day: date.getDate() }
})
const firstWeekday = computed(() => (parseDateKey(durationFrom.value).getDay() + 6) % 7)
const dayGroups = computed(() => groups.value.map(group => ({
  ...group,
  items: group.items.filter(plan => cellPlanId(plan, selectedCell.value) != null),
  emptyLabel: group.emptyLabel ?? t('tracker.habits_empty', '这一天没有习惯'),
})))

// Scroll this rail only. scrollIntoView would also move the dashboard on login.
function centerDate() {
  const rail = picker.value
  const date = rail?.querySelector('[aria-pressed="true"]')
  if (!date) return
  rail.scrollLeft = date.offsetLeft + date.offsetWidth / 2 - rail.clientWidth / 2
}
watch([picker, selectedTaskDateKey], centerDate, { flush: 'post' })

const summary = computed(() => {
  if (!monthStatus.value.hasData) return []
  const { done: doneChecks, total: totalChecks, perfectDays, scores } = monthProgress.value
  const best = scores.reduce((best, row) => !best || row.pct > best.pct ? row : best, null)
  const bestPlan = best?.plan
  const bestPct = best?.pct

  return [
    { val: totalChecks ? `${Math.round(doneChecks / totalChecks * 100)}%` : '—', lbl: t('year.summary.completion', 'Month Completion') },
    { val: `${doneChecks}/${totalChecks}`, lbl: t('year.summary.total', 'Checks Done') },
    { val: perfectDays, lbl: t('year.summary.perfect', 'Perfect Days') },
    {
      val: bestPlan ? `${bestPct}%` : '—',
      lbl: bestPlan
        ? t('tracker.best_suffix', '{name} · best', { name: bestPlan.name.split(' ').slice(0, 2).join(' ') })
        : t('year.summary.best', 'Best Habit'),
    },
  ]
})

function prevMonth() {
  trackerMonth.value -= 1
  if (trackerMonth.value < 0) {
    trackerMonth.value = 11
    trackerYear.value -= 1
  }
}

function nextMonth() {
  trackerMonth.value += 1
  if (trackerMonth.value > 11) {
    trackerMonth.value = 0
    trackerYear.value += 1
  }
}

function goToday() {
  const date = parseDateKey(tKey.value)
  trackerYear.value = date.getFullYear()
  trackerMonth.value = date.getMonth()
  selectedTaskDateKey.value = tKey.value
}

async function loadMonth() {
  if (durationFrom.value > durationTo.value) return
  await checks.fetchRange(durationFrom.value, durationTo.value).catch(reportLoadError)
}

watch(tKey, (next, previous) => {
  const currentMonth = durationScopeKey.value
  if (selectedTaskDateKey.value === previous) goToday()
  if (next.startsWith(currentMonth)) void loadMonth()
})

watch([trackerYear, trackerMonth], () => {
  selectedTaskDateKey.value = defaultTaskDateForMonth(trackerYear.value, trackerMonth.value)
  checkError.value = ''
})

watch(durationScopeKey, loadMonth)
onMounted(loadMonth)
</script>

<style scoped>
.tracker-heading, .tracker-day-check {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  width: 100%;
  border: 0;
  background: none;
  color: inherit;
  font: inherit;
  cursor: pointer;
  padding: 0;
}
.tracker-heading { gap: 3px; min-width: 24px; min-height: 30px; }
.tracker-heading .col-day-num { font-size: 11px; }
.tracker-by-day { min-width: 0; width: 100%; }
.tracker-day-picker {
  position: relative;
  display: flex;
  gap: 4px;
  padding: 4px 0 8px;
  overflow-x: auto;
  overscroll-behavior-x: contain;
}
.tracker-day-picker button {
  flex: 1 0 46px;
  min-height: 56px;
  background: var(--surface);
  color: var(--dark);
  border: 1px solid var(--faint);
  border-radius: 10px;
  font-size: 12px;
}
.tracker-day-picker button strong { display: block; font-size: 16px; margin-top: 2px; }
.tracker-day-picker [aria-current=date] { border-color: var(--dark); }
.tracker-day-picker [aria-pressed=true] { background: var(--dark); color: var(--bg); }
.tracker-day-summary, .tracker-day-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.tracker-day-summary { font-size: 13px; padding: 10px 6px 0 0; }
.tracker-day-group h3, .tracker-day-group p { font-size: 13px; color: var(--mid); margin: 12px 0 6px; }
.tracker-day-group { padding-bottom: 4px; overflow-wrap: anywhere; }
.tracker-day-row { border-bottom: 1px solid var(--faint); padding: 6px 0; }
.tracker-day-name { min-width: 0; font-size: 15px; overflow-wrap: anywhere; }
.tracker-day-name small { display: block; color: var(--mid); font-size: 12px; margin-top: 4px; }
.tracker-day-check { min-height: 48px; flex: 0 0 48px; }
.tracker-day-check:disabled { cursor: default; }
.tracker-day-check .chk-box { width: 23px; height: 23px; }
.tracker-day-check .chk-box.chk-done::after { width: 5px; height: 10px; }
@media (max-width: 760px), (pointer: coarse) {
  .s3-nav button { min-width: 48px; min-height: 44px; font-size: 16px; }
  .tsumm-lbl { overflow-wrap: anywhere; }
}
</style>
