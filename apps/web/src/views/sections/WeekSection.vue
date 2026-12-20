<template>
  <section class="section">
    <div class="week-header">
      <span class="week-title">{{ t('week.prefix', 'Week') }} {{ pad(weekNumber) }}</span>
      <span class="week-range">{{ rangeLabel }}</span>
    </div>

    <div class="week-view-switch">
      <button
        class="week-view-switch-btn"
        :class="{ active: weekView === 'ai' }"
        :aria-pressed="weekView === 'ai'"
        type="button"
        @click="weekView = 'ai'"
      >
        {{ t('week.view.ai', '周进展回顾') }}
      </button>
      <button
        class="week-view-switch-btn"
        :class="{ active: weekView === 'data' }"
        :aria-pressed="weekView === 'data'"
        type="button"
        @click="weekView = 'data'"
      >
        {{ t('week.view.data', '数据详情') }}
      </button>
    </div>

    <div v-show="weekView === 'ai'" class="week-ai-panel">
      <div v-if="aiStatus === 'loading'" class="week-ai-loading">
        {{ t('week.summary.loading', '正在整理本周观察…') }}
      </div>
      <div v-if="aiError || lastUpdated" class="week-ai-banner" role="status">
        <span v-if="aiError">{{ aiError }}</span>
        <span v-if="lastUpdated">{{ t('week.last_update', '上次更新') }} {{ lastUpdated }}</span>
        <button v-if="aiError" type="button" :disabled="aiStatus === 'loading'" @click="refreshWeekly">
          {{ t('week.refresh', '重新读取') }}
        </button>
      </div>
      <div v-if="insightFailed" class="week-ai-banner" role="alert">
        {{ t('week.insight.failed', '本周活动分析读取失败。') }}
        <button type="button" @click="loadWeeklyInsight">{{ t('common.retry', '重试') }}</button>
      </div>
      <WeeklyReviewPanel
        v-if="weeklyResult && (weeklyResult.page || weeklyResult.content || weeklyResult.notice === 'no_data' || weeklyResult.status === 'no_data')"
        :result="weeklyResult"
        :weekly-insight="weeklyInsight"
      />
    </div>

    <CheckRangeNotice v-if="weekView === 'data'" :status="weekStatus" @retry="loadWeekChecks" />
    <div v-if="weekStatus.hasData" v-show="weekView === 'data'" class="week-data-panel">
      <p v-if="daysOverflow" id="week-days-hint" class="week-days-hint">
        {{ t('week.days_scroll', 'Swipe sideways to see all seven days') }}
      </p>
      <div
        ref="daysRow" class="week-days-row" role="region"
        :aria-label="rangeLabel" :tabindex="daysOverflow ? 0 : undefined"
        :aria-describedby="daysOverflow ? 'week-days-hint' : undefined"
      >
        <div
          v-for="(day, index) in weekDays"
          :key="index"
          class="week-day-card"
          :class="weekDayClasses(day)"
        >
          <div class="wdc-label">{{ day.label }}</div>
          <div class="wdc-date-num">{{ pad(day.date.getDate()) }}</div>
          <div class="wdc-pct">{{ day.pct !== null ? `${day.pct}%` : '—' }}</div>
          <div class="wdc-bar-track">
            <div class="wdc-bar-fill" :style="{ width: `${day.pct || 0}%` }" />
          </div>
          <div class="wdc-tasks">
            {{ day.pct !== null
              ? `${day.done}/${day.total}`
              : day.isFuture
                ? t('week.upcoming', 'upcoming')
                : t('week.no_data', 'no plans') }}
          </div>
        </div>
      </div>

      <div class="week-chart-switch">
        <button
          v-for="tab in chartTabs"
          :key="tab.key"
          class="week-chart-switch-btn"
          type="button"
          :aria-pressed="activeChart === tab.key"
          :class="{ active: activeChart === tab.key }"
          @click="activeChart = tab.key"
        >
          {{ tab.label }}
        </button>
      </div>

      <div class="charts-row">
        <div class="chart-card" :class="{ active: activeChart === 'radar' }">
          <div class="chart-card-label">{{ t('week.chart.radar', 'Habit balance') }}</div>
          <div ref="radarEl" class="chart chart-radar" />
        </div>
        <div class="chart-card" :class="{ active: activeChart === 'bar' }">
          <div class="chart-card-label">{{ t('week.chart.bar', 'Daily completion') }}</div>
          <div ref="barEl" class="chart chart-bar" />
        </div>
        <div class="chart-card" :class="{ active: activeChart === 'line' }">
          <div class="chart-card-label">{{ t('week.chart.line', '28-day momentum') }}</div>
          <div ref="lineEl" class="chart chart-line" />
        </div>
      </div>

      <div class="week-insight" :class="{ 'no-best-day': !bestDay }">
        <div class="insight-item">
          <div class="insight-val">{{ avg === null ? '—' : avg + '%' }}</div>
          <div class="insight-label">{{ t('week.insight.avg', 'Avg Completion') }}</div>
          <div class="insight-delta up">{{ t('week.this_week', 'this week') }}</div>
        </div>
        <div class="insight-item">
          <div class="insight-val">{{ activeDays }}</div>
          <div class="insight-label">{{ t('week.insight.active', 'Active Days') }}</div>
          <div class="insight-delta">{{ t('week.planned_days', '{count} days with plans so far', { count: plannedDays }) }}</div>
        </div>
        <div v-if="bestDay" class="insight-item">
          <div class="insight-val">{{ bestDay }}</div>
          <div class="insight-label">{{ t('week.insight.best_day', 'Best Day') }}</div>
          <div class="insight-delta up">{{ t('week.peak', 'Peak {value}%', { value: maxPct }) }}</div>
        </div>
        <div class="insight-item">
          <div class="insight-val">{{ weakSlot.label }}</div>
          <div class="insight-label">{{ t('week.insight.weak_slot', 'Weakest Slot') }}</div>
          <div class="insight-delta">{{ weakSlot.detail }}</div>
        </div>
      </div>

      <div class="week-diagnostics">
        <div class="diagnostic-card">
          <div class="diagnostic-label">{{ t('week.diagnostic.debt', 'Task debt') }}</div>
          <div class="diagnostic-value">{{ debtPlan.name }}</div>
          <div class="diagnostic-copy">{{ debtPlan.detail }}</div>
        </div>
        <div class="diagnostic-card">
          <div class="diagnostic-label">{{ t('week.diagnostic.recovery', 'Recovery') }}</div>
          <div class="diagnostic-value">{{ recoveryLabel }}</div>
          <div class="diagnostic-copy">{{ recoveryCopy }}</div>
        </div>
        <div class="diagnostic-card">
          <div class="diagnostic-label">{{ t('week.diagnostic.structure', 'Structure') }}</div>
          <div class="diagnostic-value">{{ structureLabel }}</div>
          <div class="diagnostic-copy">{{ structureCopy }}</div>
        </div>
      </div>

      <DurationHoursPanel
        scope="week"
        :active="weekView === 'data'"
        :scope-key="durationScopeKey"
        :from="durationFrom"
        :to="durationTo"
      />
    </div>
  </section>
</template>

<script setup>
import { reportLoadError } from '@/shared/api/backgroundLoad'
import { computed, onBeforeUnmount, onMounted, ref, watch, watchPostEffect } from 'vue'
import * as echarts from '@/shared/charts/dashboard'
import DurationHoursPanel from '@/components/stats/DurationHoursPanel.vue'
import WeeklyReviewPanel from '@/components/reviews/WeeklyReviewPanel.vue'
import { completionPctForDate, getWeekStart, parseDateKey, periodProgress, progressPct, toDateKey } from '@plainlist/shared'
import { useTodayKey } from '@/shared/clock/useTodayKey'
import { isoWeekScopeKey, weekDateRange } from '@/features/duration-stats/scopeKeys'
import { usePlansStore } from '@/features/plans/model/usePlansStore'
import CheckRangeNotice from '@/features/checks/CheckRangeNotice.vue'
import { useChecksStore } from '@/features/checks/model/useChecksStore'
import { useReviewsStore } from '@/features/reviews/model/useReviewsStore'
import { presentWeeklyReview } from '@/features/reviews/model/weeklyReviewPresentation'
import { useMarketplaceStore } from '@/features/plugins/model/useMarketplaceStore'
import { useI18nStore } from '@/shared/i18n/useI18nStore'
import { useApi } from '@/shared/api/useApi'

const plansStore = usePlansStore()
const checksStore = useChecksStore()
const reviewsStore = useReviewsStore()
const pluginsStore = useMarketplaceStore()
const i18n = useI18nStore()
const weekView = ref('ai')
const aiStatus = ref('loading')
const aiError = ref('')
const weeklyResult = ref(null)
const weeklyInsight = ref(null)
const insightFailed = ref(false)
const api = useApi()
function t(key, fallback, params) { return i18n.t(key, fallback, params) }

const radarEl = ref(null)
const barEl = ref(null)
const lineEl = ref(null)
const activeChart = ref('bar')
const daysRow = ref(null)
const daysOverflow = ref(false)

const DAYS_S_DEFAULT = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat']
const MONTHS_S_DEFAULT = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']

function pad(value) { return String(value).padStart(2, '0') }

const todayKey = useTodayKey()
const today = computed(() => parseDateKey(todayKey.value))
const dayNamesShort = computed(() => i18n.L('DAYS_S', DAYS_S_DEFAULT))
const monthNamesShort = computed(() => i18n.L('MONTHS_S', MONTHS_S_DEFAULT))

const monday = computed(() => getWeekStart(today.value))
const durationRange = computed(() => weekDateRange(today.value))
const durationFrom = computed(() => durationRange.value.from)
const durationTo = todayKey
const durationScopeKey = computed(() => isoWeekScopeKey(today.value))
const checksFrom = computed(() => toDateKey(rangeDates(35)[0]))
const weekStatus = computed(() => checksStore.rangeStatus(checksFrom.value, todayKey.value))
const weekNumber = computed(() => durationScopeKey.value.slice(-2))

const rangeLabel = computed(() => {
  const sunday = new Date(monday.value)
  sunday.setDate(monday.value.getDate() + 6)

  if (i18n.locale === 'zh-CN') {
    return `${monthNamesShort.value[monday.value.getMonth()]}${monday.value.getDate()}日 - ${monthNamesShort.value[sunday.getMonth()]}${sunday.getDate()}日`
  }

  return `${monthNamesShort.value[monday.value.getMonth()]} ${monday.value.getDate()} - ${monthNamesShort.value[sunday.getMonth()]} ${sunday.getDate()}`
})

const chartTabs = computed(() => [
  { key: 'bar', label: t('week.chart.bar_short', 'Day') },
  { key: 'line', label: t('week.chart.line_short', 'Momentum') },
  { key: 'radar', label: t('week.chart.radar_short', 'Habits') },
])

function pctForDate(date) {
  if (date > today.value) return null
  return completionPctForDate(plansStore.plans, checksStore.checks, toDateKey(date))?.pct ?? null
}

const weekDays = computed(() => Array.from({ length: 7 }, (_, index) => {
  const date = new Date(monday.value)
  date.setDate(monday.value.getDate() + index)
  const info = date > today.value
    ? null
    : completionPctForDate(plansStore.plans, checksStore.checks, toDateKey(date))
  const pct = info?.pct ?? null
  return {
    date,
    label: dayNamesShort.value[date.getDay()],
    isToday: date.toDateString() === today.value.toDateString(),
    isFuture: date > today.value,
    isComplete: pct === 100,
    isMissed: pct === 0,
    pct,
    done: info?.done ?? 0,
    total: info?.total ?? 0,
  }
}))

const pcts = computed(() => weekDays.value.map((day) => day.pct))
const dayLabels = computed(() => weekDays.value.map((day) => day.label))
const avg = computed(() => progressPct(weekScores.value))
const plannedDays = computed(() => weekDays.value.filter(day => day.total > 0).length)
const completedDays = computed(() => weekDays.value.filter(day => day.done > 0))
const activeDays = computed(() => completedDays.value.length)
const maxPct = computed(() => Math.max(0, ...completedDays.value.map(day => day.pct)))
const bestDay = computed(() => {
  if (!activeDays.value) return ''
  // Rank the exact completion rates before rounding them for display.
  const best = Math.max(...completedDays.value.map(day => day.done / day.total))
  const tied = completedDays.value.filter(day => day.done / day.total === best)
  if (tied.length === 7) return t('week.all_days', 'All seven days')
  const names = i18n.L('DAYS', DAYS_S_DEFAULT)
  return tied.map(day => names[day.date.getDay()]).join(i18n.locale === 'zh-CN' ? '、' : ', ')
})


function rangeDates(days) {
  return Array.from({ length: days }, (_, index) => {
    const date = new Date(today.value)
    date.setHours(0, 0, 0, 0)
    date.setDate(date.getDate() - (days - 1 - index))
    return date
  }).filter((date) => date <= today.value)
}

const momentumDays = computed(() => rangeDates(28).map((date) => ({
  date,
  key: toDateKey(date),
  pct: pctForDate(date),
})))

const momentumSeries = computed(() => momentumDays.value.map((day, index, list) => {
  const from = Math.max(0, index - 6)
  const values = list.slice(from, index + 1).map((item) => item.pct).filter((value) => value !== null)
  return values.length
    ? Math.round(values.reduce((left, right) => left + right, 0) / values.length)
    : null
}))

const weekScores = computed(() => periodProgress(
  plansStore.plans, checksStore.checks, weekDays.value.map(day => toDateKey(day.date)), todayKey.value,
).scores)
const habitScores = computed(() => weekScores.value.filter(row => row.plan.type === 'habit'))
const habits = computed(() => habitScores.value.map(row => row.plan))

const debtPlan = computed(() => {
  const target = weekScores.value.filter(row => row.done < row.total)
    .sort((left, right) => left.pct - right.pct)[0]
  if (!target) return {
    name: '—',
    detail: weekScores.value.length
      ? t('week.diagnostic.complete', '本周已到期事项全部完成')
      : t('week.diagnostic.waiting', 'Need real checked days before ranking weak points.'),
  }
  return {
    name: target.plan.name,
    detail: t('week.diagnostic.debt_detail', '{pct}% this week. Move it earlier or shrink the task.', { pct: target.pct }),
  }
})

const slotDefs = computed(() => [
  { label: t('group.morning_early', 'Before 9:00'), test: (hour) => hour < 9 },
  { label: t('group.morning', '9:00-13:00'), test: (hour) => hour >= 9 && hour < 13 },
  { label: t('group.afternoon', '13:00-18:00'), test: (hour) => hour >= 13 && hour < 18 },
  { label: t('group.evening', 'After 18:00'), test: (hour) => hour >= 18 },
])

const weakSlot = computed(() => {
  const ranked = slotDefs.value
    .map(slot => ({
      label: slot.label,
      pct: progressPct(weekScores.value.filter(({ plan }) => slot.test(Number.parseInt(plan.time, 10)))),
    }))
    .filter(slot => slot.pct !== null)
    .sort((left, right) => left.pct - right.pct)

  const target = ranked[0]
  if (!target) {
    return { label: '—', detail: t('week.diagnostic.no_slot', 'No timed plans yet.') }
  }
  return {
    label: target.label,
    detail: t('week.diagnostic.slot_detail', '{pct}% completion', { pct: target.pct }),
  }
})

const recoveryLabel = computed(() => {
  const values = pcts.value.filter((value) => value !== null)
  if (values.length < 2) return '—'
  const last = values[values.length - 1]
  const previous = values[values.length - 2]
  const delta = last - previous
  return delta >= 0 ? `+${delta}%` : `${delta}%`
})

const recoveryCopy = computed(() => {
  if (recoveryLabel.value === '—') return t('week.diagnostic.recovery_empty', 'Need at least two tracked days.')
  return t('week.diagnostic.recovery_copy', 'Change from the previous tracked day.')
})

const habitAvg = computed(() => progressPct(habitScores.value))
const todoAvg = computed(() => progressPct(weekScores.value.filter(row => row.plan.type === 'todo')))

const structureLabel = computed(() => {
  if (habitAvg.value === null && todoAvg.value === null) return '—'
  return `${habitAvg.value ?? '—'} / ${todoAvg.value ?? '—'}`
})

const structureCopy = computed(() => t('week.diagnostic.structure_copy', 'habit / task completion split'))

function weekDayClasses(day) {
  return {
    'today-card': day.isToday,
    'future-card': day.isFuture,
    'complete-card': day.isComplete,
    'missed-card': day.isMissed && !day.isToday,
  }
}

function getCSSVar(name) {
  return pluginsStore.themeVars[name] ?? getComputedStyle(document.documentElement).getPropertyValue(name).trim()
}

function buildRadarOption() {
  const indicators = habits.value.length
    ? habits.value.map((habit) => ({ name: habit.name.split(' ').slice(0, 2).join(' '), max: 100 }))
    : [{ name: t('week.no_habits', 'No habits'), max: 100 }]
  const values = habitScores.value.length ? habitScores.value.map((item) => item.pct) : [0]
  const dark = getCSSVar('--dark')
  const faint = getCSSVar('--faint')
  const muted = getCSSVar('--muted')
  return {
    backgroundColor: 'transparent',
    radar: {
      indicator: indicators,
      shape: 'polygon',
      splitNumber: 3,
      axisName: { color: muted, fontSize: 9 },
      splitLine: { lineStyle: { color: faint } },
      splitArea: { areaStyle: { color: ['transparent'] } },
      axisLine: { lineStyle: { color: faint } },
    },
    series: [{
      type: 'radar',
      data: [{
        value: values,
        lineStyle: { color: dark, width: 1.5 },
        areaStyle: { color: faint },
        itemStyle: { color: dark },
      }],
    }],
  }
}

function buildBarOption() {
  const dark = getCSSVar('--dark')
  const mid = getCSSVar('--mid')
  const muted = getCSSVar('--muted')
  const faint = getCSSVar('--faint')
  const faint2 = getCSSVar('--faint2')
  return {
    backgroundColor: 'transparent',
    grid: { top: 8, bottom: 24, left: 24, right: 8 },
    xAxis: {
      type: 'category',
      data: dayLabels.value,
      axisLabel: { fontFamily: 'monospace', fontSize: 9, color: muted },
      axisLine: { show: false },
      axisTick: { show: false },
    },
    yAxis: {
      type: 'value',
      max: 100,
      axisLabel: { fontFamily: 'monospace', fontSize: 9, color: faint, formatter: '{value}%' },
      splitLine: { lineStyle: { color: faint } },
      axisLine: { show: false },
      axisTick: { show: false },
    },
    series: [{
      type: 'bar',
      barMaxWidth: 20,
      data: pcts.value.map((value) => ({
        value,
        itemStyle: {
          color: value === null ? faint2 : value >= 80 ? dark : value >= 60 ? mid : muted,
          borderRadius: [3, 3, 0, 0],
        },
      })),
    }],
  }
}

function buildLineOption() {
  const dark = getCSSVar('--dark')
  const faint = getCSSVar('--faint')
  const muted = getCSSVar('--muted')
  const mid = getCSSVar('--mid')
  const labels = momentumDays.value.map((day) => `${day.date.getMonth() + 1}/${day.date.getDate()}`)
  return {
    backgroundColor: 'transparent',
    grid: { top: 8, bottom: 24, left: 24, right: 8 },
    xAxis: {
      type: 'category',
      data: labels,
      axisLabel: { fontFamily: 'monospace', fontSize: 9, color: muted },
      axisLine: { show: false },
      axisTick: { show: false },
    },
    yAxis: {
      type: 'value',
      max: 100,
      axisLabel: { fontFamily: 'monospace', fontSize: 9, color: faint, formatter: '{value}' },
      splitLine: { lineStyle: { color: faint } },
      axisLine: { show: false },
      axisTick: { show: false },
    },
    series: [
      {
        name: t('week.chart.raw', 'daily'),
        type: 'bar',
        barMaxWidth: 7,
        data: momentumDays.value.map((day) => day.pct),
        itemStyle: { color: faint, borderRadius: [2, 2, 0, 0] },
      },
      {
        name: t('week.chart.rolling', '7-day average'),
        type: 'line',
        smooth: true,
        data: momentumSeries.value,
        lineStyle: { color: dark, width: 2 },
        itemStyle: { color: dark },
        areaStyle: { color: `${mid}18` },
        symbol: 'circle',
        symbolSize: 3,
      },
    ],
  }
}

const charts = [
  { element: radarEl, option: buildRadarOption },
  { element: barEl, option: buildBarOption },
  { element: lineEl, option: buildLineOption },
]

function disposeCharts() {
  for (const chart of charts) {
    chart.instance?.dispose()
    chart.instance = null
  }
}

const layoutVersion = ref(0)
function refreshLayout() { layoutVersion.value++ }
watch(daysRow, (row, _, cleanup) => {
  if (!row || typeof ResizeObserver === 'undefined') return
  const observer = new ResizeObserver(refreshLayout)
  observer.observe(row)
  cleanup(() => observer.disconnect())
})

// Wait for v-show and the mobile chart switch to settle. Hidden charts do
// not read any series data or initialize SVGs in zero-width containers.
watchPostEffect(() => {
  if (!weekStatus.value.hasData) return disposeCharts()
  if (weekView.value !== 'data') return
  void activeChart.value
  void layoutVersion.value
  const row = daysRow.value
  daysOverflow.value = Boolean(row && row.scrollWidth > row.clientWidth)
  for (const chart of charts) {
    const el = chart.element.value
    if (!el?.clientWidth || !el.clientHeight) continue
    if (!chart.instance) {
      chart.instance = echarts.init(el, null, { renderer: 'svg' })
    } else if (chart.instance.getWidth() !== el.clientWidth || chart.instance.getHeight() !== el.clientHeight) {
      chart.instance.resize()
    }
    chart.instance.setOption(chart.option(), true)
  }
})

const lastUpdated = computed(() => {
  const result = weeklyResult.value
  const stamp = result?.page?.currentWeek?.generatedAt || result?.generatedAt || result?.page?.previousClosedWeek?.generatedAt
  if (!stamp || Number.isNaN(Date.parse(stamp))) return ''
  return new Date(stamp).toLocaleString(i18n.locale)
})

let summaryRequest = 0
let insightRequest = 0
async function loadAiSummary() {
  const version = ++summaryRequest
  aiStatus.value = 'loading'
  aiError.value = ''
  try {
    const result = await reviewsStore.fetchWeeklySummary()
    if (version !== summaryRequest) return
    weeklyResult.value = result
    const presentation = presentWeeklyReview(result, t)
    aiStatus.value = result.status
    const empty = (result.page?.trueEmpty || !result.page)
      && (result.notice === 'no_data' || result.status === 'no_data')
    aiError.value = empty ? '' : presentation.message
  } catch {
    if (version !== summaryRequest) return
    aiError.value = t('week.summary.fetch_error', '周回顾读取失败，请重试。数据详情仍可查看。')
    aiStatus.value = 'error'
  }
}

async function loadWeeklyInsight() {
  const version = ++insightRequest
  insightFailed.value = false
  try {
    const result = await api.get(`/activity/weekly?weekStart=${durationFrom.value}`)
    if (version === insightRequest) weeklyInsight.value = result?.content ?? null
  } catch {
    if (version === insightRequest) {
      insightFailed.value = true
      weeklyInsight.value = null
    }
  }
}

function refreshWeekly() {
  void loadAiSummary()
  void loadWeeklyInsight()
}

function loadWeekChecks() {
  return checksStore.fetchRange(checksFrom.value, todayKey.value).catch(reportLoadError)
}

function loadWeek() {
  void loadWeekChecks()
  refreshWeekly()
}

watch(todayKey, () => {
  weeklyResult.value = null
  weeklyInsight.value = null
  loadWeek()
})

onMounted(() => {
  document.addEventListener('theme:changed', refreshLayout)
  window.addEventListener('resize', refreshLayout)
  window.addEventListener('chatgpt-activity:synced', refreshWeekly)
  loadWeek()
})

onBeforeUnmount(() => {
  summaryRequest++
  insightRequest++
  window.removeEventListener('chatgpt-activity:synced', refreshWeekly)
  document.removeEventListener('theme:changed', refreshLayout)
  window.removeEventListener('resize', refreshLayout)
  disposeCharts()
})
</script>

<style scoped>
.week-ai-banner { display: flex; flex-wrap: wrap; gap: .7rem; align-items: center; }
.week-ai-banner button { padding: .4rem .65rem; color: var(--dark); border: 1px solid var(--muted); border-radius: 6px; cursor: pointer; }
.section {
  /* Keep global top padding so sticky nav does not cover the title */
  padding-left: calc(20px + var(--safe-left, 0px));
  padding-right: calc(20px + var(--safe-right, 0px));
  padding-bottom: 2rem;
  justify-content: flex-start;
}

.week-header { display: flex; align-items: baseline; gap: 1rem; margin-bottom: 1rem; }
.week-title  { font-size: 1.4rem; font-weight: 700; }
.week-range  { font-size: .85rem; color: var(--muted); }

.week-view-switch {
  display: flex;
  flex-wrap: wrap;
  gap: .55rem;
  margin-bottom: 1rem;
}
.week-view-switch-btn {
  border: 1px solid var(--faint);
  border-radius: 999px;
  background: color-mix(in srgb, var(--surface) 84%, var(--bg));
  color: var(--mid);
  padding: .45rem .9rem;
  font-family: var(--mono);
  font-size: .68rem;
  letter-spacing: .08em;
  cursor: pointer;
  transition: border-color .15s ease, color .15s ease, background .15s ease;
}
.week-view-switch-btn.active {
  border-color: var(--dark);
  background: var(--dark);
  color: var(--bg);
}

.week-ai-banner {
  margin: 0 0 1rem;
  padding: .7rem .9rem;
  border: 1px solid var(--faint);
  border-radius: 8px;
  background: color-mix(in srgb, var(--surface) 88%, var(--bg));
  color: var(--mid);
  font-size: .78rem;
}

.week-ai-panel {
  max-width: 46rem;
  margin-bottom: 1.5rem;
}
.week-ai-kicker {
  margin-bottom: 1rem;
  font-family: var(--mono);
  font-size: .62rem;
  letter-spacing: .12em;
  text-transform: uppercase;
  color: var(--muted);
}
.week-ai-range { color: var(--muted); font-size: .78rem; margin: -.35rem 0 .75rem; }
.week-ai-empty { color: var(--mid); margin: 1rem 0; }
.week-ai-loading {
  color: var(--muted);
  font-size: .85rem;
}
.week-ai-block {
  margin-bottom: 1.1rem;
}
.week-ai-block h3 {
  margin: 0 0 .35rem;
  font-family: var(--mono);
  font-size: .62rem;
  letter-spacing: .1em;
  text-transform: uppercase;
  color: var(--muted);
  font-weight: 600;
}
.week-ai-block p,
.week-ai-block li {
  margin: 0;
  color: var(--dark);
  font-size: .92rem;
  line-height: 1.65;
}
.week-ai-block ul {
  margin: 0;
  padding-left: 1.1rem;
}

.week-data-panel, .chart-card, .insight-item { min-width: 0; }
.week-days-hint { font-size: .8rem; color: var(--mid); margin: 0 0 .4rem; }
.week-days-row {
  display: grid;
  grid-template-columns: repeat(7, minmax(4rem, 1fr));
  overflow-x: auto;
  overscroll-behavior-inline: contain;
  scroll-snap-type: x proximity;
  gap: .6rem;
  margin-bottom: 1.5rem;
}
.week-day-card {
  scroll-snap-align: start;
  overflow-wrap: anywhere;
  border: 1px solid var(--faint);
  border-radius: 8px;
  padding: .6rem .4rem;
  text-align: center;
  background: var(--surface);
  transition: border-color .15s ease, background .15s ease, transform .15s ease;
}
.week-day-card:hover {
  border-color: color-mix(in srgb, var(--mid) 30%, var(--surface));
  transform: translateY(-1px);
}
.week-day-card.today-card {
  background: var(--dark);
  border-color: var(--dark);
  color: var(--bg);
}
.week-day-card.future-card {
  border-style: dashed;
  background: color-mix(in srgb, var(--surface) 70%, var(--bg));
  color: var(--muted);
}
.week-day-card.complete-card:not(.today-card) {
  border-color: color-mix(in srgb, var(--dark) 26%, var(--surface));
  background: color-mix(in srgb, var(--surface) 90%, var(--dark) 5%);
}
.week-day-card.missed-card:not(.today-card) {
  border-color: color-mix(in srgb, var(--faint) 92%, var(--dark));
}
.wdc-label    { font-size: .6rem; font-weight: 600; letter-spacing: .05em; color: inherit; opacity: .6; }
.wdc-date-num { font-size: 1.1rem; font-weight: 700; margin: .2rem 0; }
.wdc-pct      { font-size: .75rem; font-weight: 600; }
.wdc-bar-track {
  height: 3px;
  background: var(--faint);
  border-radius: 2px;
  margin: .4rem 0;
  overflow: hidden;
}
.today-card .wdc-bar-track { background: color-mix(in srgb, var(--bg) 20%, transparent); }
.wdc-bar-fill  { height: 100%; background: currentColor; border-radius: 2px; transition: width .3s; }
.wdc-tasks     { font-size: .6rem; opacity: .5; }

.week-chart-switch {
  display: none;
  gap: .55rem;
  margin-bottom: 1rem;
}
.week-chart-switch-btn {
  border: 1px solid var(--faint);
  border-radius: 999px;
  background: color-mix(in srgb, var(--surface) 84%, var(--bg));
  color: var(--mid);
  padding: .45rem .8rem;
  font-family: var(--mono);
  font-size: .65rem;
  letter-spacing: .08em;
  text-transform: uppercase;
  cursor: pointer;
  transition: border-color .15s ease, color .15s ease, background .15s ease;
}
.week-chart-switch-btn.active {
  border-color: var(--dark);
  background: var(--dark);
  color: var(--bg);
}

.charts-row {
  display: grid;
  grid-template-columns: 1fr 1.5fr 1.5fr;
  gap: 1rem;
  margin-bottom: 1.5rem;
}
.chart-card {
  border: 1px solid var(--faint);
  border-radius: 12px;
  padding: .85rem .95rem .7rem;
  background: color-mix(in srgb, var(--surface) 92%, var(--bg));
}
.chart-card-label {
  margin-bottom: .55rem;
  font-size: .62rem;
  letter-spacing: .11em;
  text-transform: uppercase;
  color: var(--muted);
}
.chart { height: 180px; }

.week-insight {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: .8rem;
}
.insight-item {
  border: 1px solid var(--faint);
  border-radius: 8px;
  padding: .8rem 1rem;
}
.insight-val   { font-size: 1.4rem; font-weight: 700; overflow-wrap: anywhere; }
.insight-label { font-size: .7rem; color: var(--muted); margin: .2rem 0; }
.insight-delta { font-size: .65rem; color: var(--muted); }
.insight-delta.up { color: var(--mid); }

.week-diagnostics {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: .8rem;
  margin-top: .8rem;
}

.diagnostic-card {
  min-width: 0;
  border: 1px solid var(--faint);
  border-radius: 8px;
  padding: .8rem 1rem;
  background: color-mix(in srgb, var(--surface) 88%, var(--bg));
}

.diagnostic-label {
  font-family: var(--mono);
  font-size: .62rem;
  letter-spacing: .1em;
  text-transform: uppercase;
  color: var(--muted);
}

.diagnostic-value {
  margin-top: .35rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 1rem;
  font-weight: 700;
}

.diagnostic-copy {
  margin-top: .2rem;
  color: var(--muted);
  font-size: .68rem;
  line-height: 1.45;
}

@media (min-width: 769px) {
  .week-insight.no-best-day { grid-template-columns: repeat(3, minmax(0, 1fr)); }
}

@media (max-width: 900px) {
  .charts-row {
    grid-template-columns: 1fr;
  }

  .week-diagnostics {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 768px), (pointer: coarse) {
  .week-view-switch-btn, .week-chart-switch-btn, .week-ai-banner button {
    min-width: 44px;
    min-height: 44px;
    font-size: .8rem;
  }
  .wdc-label, .wdc-tasks { font-size: .75rem; }
}

@media (max-width: 768px) {
  .week-chart-switch {
    display: flex;
    flex-wrap: wrap;
  }

  .charts-row {
    display: block;
  }

  .chart-card {
    display: none;
    margin-bottom: 1rem;
  }

  .chart-card.active {
    display: block;
  }

  .week-insight {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 520px) {
  .week-insight {
    grid-template-columns: 1fr;
  }
}
</style>
