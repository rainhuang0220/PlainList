<template>
  <div v-if="from <= to" class="year-journal-section" :aria-busy="loading">
    <div class="year-journal-head">
      <div class="year-journal-copy">
        <div class="year-journal-kicker">{{ t('year.journal.kicker', '年度回顾') }}</div>
        <div class="year-journal-title">{{ t('year.journal.title', '日记与总结') }}</div>
      </div>
    </div>

    <div class="year-journal-toolbar">
      <input
        v-model="journalQuery"
        class="year-journal-search"
        type="search"
        :aria-label="t('year.journal.search_ph', '搜索日记内容...')"
        :placeholder="t('year.journal.search_ph', '搜索日记内容...')"
      />
      <div class="year-journal-filters">
        <button
          v-for="option in journalQuarterOptions"
          :key="option.value"
          class="year-journal-filter-btn"
          :class="{ active: journalQuarter === option.value }"
          type="button"
          :aria-pressed="journalQuarter === option.value"
          @click="selectQuarter(option.value)"
        >
          {{ option.label }}
        </button>
        <select v-model="journalMonth" class="year-journal-month-select"
                :aria-label="t('calendar.month_slider', '选择月份')" @change="syncQuarter">
          <option value="all">{{ t('year.journal.month_all', '全部月份') }}</option>
          <option v-for="monthIndex in 12" :key="monthIndex" :value="String(monthIndex)">
            {{ monthLabelFor(monthIndex) }}
          </option>
        </select>
      </div>
    </div>

    <div class="journal-results">
      <span class="journal-filter-status" role="status">
        {{ filterRange }} · {{ loading ? t('year.journal.loading', '读取中…') : failed ? '—' : t('year.journal.count', '{count} 篇', { count: filteredJournalEntries.length }) }}
      </span>
      <button v-if="filterActive" class="journal-reset" type="button" @click="resetFilters">
        {{ t('year.journal.reset', '重置筛选') }}
      </button>
    </div>

    <div v-if="failed" class="journal-load-error" role="alert">
      {{ t('year.journal.failed', '日记目录读取失败。') }}
      <button type="button" @click="reload++">{{ t('common.retry', '重试') }}</button>
    </div>
    <div v-else-if="filteredJournalEntries.length" class="year-journal-timeline">
      <article
        v-for="entry in filteredJournalEntries"
        :key="entry.dateKey"
        class="year-journal-card"
        :class="{ active: selectedJournalKey === entry.dateKey }"
      >
        <button class="year-journal-card-head" type="button" :aria-expanded="selectedJournalKey === entry.dateKey" @click="selectJournalDate(entry.dateKey)">
          <span class="year-journal-card-date">{{ entry.label }}</span>
          <span v-if="selectedJournalKey !== entry.dateKey" class="year-journal-card-preview">{{ entry.preview }}</span>
        </button>
        <div v-if="selectedJournalKey === entry.dateKey" class="year-journal-card-body">
          <p v-if="loading || bodyLoading" role="status">{{ t('year.journal.loading', '读取中…') }}</p>
          <p v-else-if="bodyFailed" role="alert" class="journal-body-error">
            {{ t('year.journal.body_failed', '无法读取正文。') }}
            <button type="button" @click="bodyRetry++">{{ t('common.retry', '重试') }}</button>
          </p>
          <div v-else class="year-journal-card-content">{{ reviews.getReview(entry.dateKey) || t('year.journal.removed', '这篇日记已清空。') }}</div>
          <div class="review-save-row">
            <span class="review-manual-hint">{{ t('year.journal.readonly_hint', '历史日记不可修改，请前往今日计划编辑') }}</span>
          </div>
        </div>
      </article>
    </div>
    <div v-else-if="!loading" class="year-journal-empty" :data-empty="currentEntries.length ? 'filtered' : 'year'">
      {{ journalEmptyMessage }}
    </div>
  </div>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import { useI18nStore } from '@/shared/i18n/useI18nStore'
import { useReviewsStore } from '@/features/reviews/model/useReviewsStore'
import { useReviewRefresh } from '@/features/reviews/model/useReviewRefresh'

const props = defineProps({
  active: { type: Boolean, default: true },
  from: { type: String, required: true },
  to: { type: String, required: true },
  monthNames: { type: Array, required: true },
  monthNamesShort: { type: Array, required: true },
})
const reviews = useReviewsStore()
const i18n = useI18nStore()
const t = (key, fallback, params) => i18n.t(key, fallback, params)
const selectedJournalKey = ref('')
const journalQuery = ref('')
const journalQuarter = ref('all')
const journalMonth = ref('all')
const entries = ref([])
const loading = ref(false)
const failed = ref(false)
const reload = ref(0)
const bodyFailed = ref(false)
const bodyLoading = ref(false)
const bodyRetry = ref(0)

function formatJournalLabel(dateKey) {
  const [y, m, d] = dateKey.split('-').map(Number)
  if (i18n.locale === 'zh-CN') {
    return `${y}年${m}月${d}日`
  }
  return `${props.monthNames[m - 1]} ${d}, ${y}`
}

function journalPreview(content) {
  const trimmed = content.trim()
  if (!trimmed) {
    return t('year.journal.preview_empty', '（空白）')
  }
  const line = Array.from(trimmed.split('\n').find((item) => item.trim()) ?? trimmed)
  return line.length > 48 ? `${line.slice(0, 47).join('')}…` : line.join('')
}

const journalQuarterOptions = computed(() => [
  { value: 'all', label: t('year.journal.quarter_all', '全年') },
  { value: '1', label: t('year.journal.quarter_1', '1-3月') },
  { value: '2', label: t('year.journal.quarter_2', '4-6月') },
  { value: '3', label: t('year.journal.quarter_3', '7-9月') },
  { value: '4', label: t('year.journal.quarter_4', '10-12月') },
])

function monthLabelFor(monthIndex) {
  if (i18n.locale === 'zh-CN') {
    return `${monthIndex}月`
  }
  return props.monthNamesShort[monthIndex - 1]
}

const filterActive = computed(() => journalQuery.value.trim() || journalMonth.value !== 'all' || journalQuarter.value !== 'all')
const filterRange = computed(() => {
  const year = props.from.slice(0, 4)
  const range = journalMonth.value === 'all'
    ? journalQuarterOptions.value.find(option => option.value === journalQuarter.value)?.label
    : monthLabelFor(Number(journalMonth.value))
  return [year, range].join(' · ')
})

function selectQuarter(value) {
  journalQuarter.value = value
  journalMonth.value = 'all'
}

function syncQuarter() {
  if (journalMonth.value !== 'all') journalQuarter.value = 'all'
}

function resetFilters() {
  selectQuarter('all')
  journalQuery.value = ''
}

// The calendar stays mounted when navigating to another dashboard section.
useReviewRefresh(() => {
  if (props.active) reload.value++
})
watch(() => props.active, active => {
  if (active) reload.value++
})

watch([
  () => props.from, () => props.to, () => journalQuery.value.trim(), reload,
], ([from, to, query], previous, cleanup) => {
  const controller = new AbortController()
  const { signal } = controller
  if (previous[0] !== from || previous[2] !== query || from > to) {
    selectedJournalKey.value = ''
    entries.value = []
  }
  failed.value = false
  loading.value = false
  if (from > to) return
  loading.value = true
  const timer = setTimeout(async () => {
    try {
      const rows = await reviews.fetchIndex(from, to, query, signal)
      if (!signal.aborted) entries.value = rows
    } catch {
      if (!signal.aborted) failed.value = true
    } finally {
      if (!signal.aborted) loading.value = false
    }
  }, query && previous[2] !== query ? 250 : 0)
  cleanup(() => {
    clearTimeout(timer)
    controller.abort()
  })
}, { immediate: true })

// A confirmed edit already contains everything needed to update its preview.
// Re-query only when a server search is active or the initial list isn't ready.
watch(() => reviews.savedReview, saved => {
  if (!saved) {
    entries.value = []
    return
  }
  const { dateKey, content, version } = saved
  if (dateKey < props.from || dateKey > props.to) return
  if (loading.value || failed.value || journalQuery.value.trim()) {
    reload.value++
    return
  }
  const remaining = entries.value.filter(row => row.dateKey !== dateKey)
  if (content.trim()) {
    remaining.push({ dateKey, version, preview: Array.from(content.trim()).slice(0, 80).join(''), matches: true })
    remaining.sort((a, b) => a.dateKey.localeCompare(b.dateKey))
  } else if (selectedJournalKey.value === dateKey) {
    selectedJournalKey.value = ''
  }
  entries.value = remaining
}, { flush: 'sync' })

// A day can change after the index was read. Reconcile only listed dates:
// a missing index entry may have been cleared remotely despite a cached body.
const currentEntries = computed(() => {
  const query = journalQuery.value.trim().toLowerCase()
  return entries.value.flatMap(entry => {
    const version = reviews.versionOf(entry.dateKey)
    if (version === undefined || version <= entry.version) return [entry]
    const preview = reviews.getReview(entry.dateKey).trim()
    if (!preview) return []
    return [{ ...entry, version, preview, matches: !query || preview.toLowerCase().includes(query) }]
  })
})

const filteredJournalEntries = computed(() => {
  const query = journalQuery.value.trim().toLowerCase()
  return currentEntries.value.flatMap(entry => {
    const key = entry.dateKey
    const month = Number(key.slice(5, 7))
    if (journalQuarter.value !== 'all' && Number(journalQuarter.value) !== Math.ceil(month / 3)) return []
    if (journalMonth.value !== 'all' && Number(journalMonth.value) !== month) return []
    const label = formatJournalLabel(key)
    if (query && !entry.matches && !label.toLowerCase().includes(query) && !key.includes(query)) return []
    return [{ dateKey: key, label, preview: journalPreview(entry.preview), version: entry.version }]
  })
})

const journalEmptyMessage = computed(() => currentEntries.value.length
  ? t('year.journal.no_match', '没有符合筛选条件的日记。')
  : t('year.journal.empty', '这一年还没有日记。'))

const selectedEntry = computed(() => filteredJournalEntries.value.find(row => row.dateKey === selectedJournalKey.value))

watch([selectedJournalKey, () => selectedEntry.value?.version, loading, bodyRetry], async ([day, version, busy, retry], previous, cleanup) => {
  bodyFailed.value = false
  bodyLoading.value = false
  if (!day || busy || failed.value) return
  if (!selectedEntry.value) {
    selectedJournalKey.value = ''
    return
  }
  let current = true
  cleanup(() => { current = false })
  bodyLoading.value = true
  try {
    // Opening or retrying explicitly must validate even a cached body: the
    // other device may have saved since this index was last fetched.
    const opened = day !== previous[0] || retry !== previous[3]
    const cached = reviews.versionOf(day) === version
    await reviews.ensureReview(day, opened && cached ? undefined : version)
  } catch {
    if (current) bodyFailed.value = true
  } finally {
    if (current) bodyLoading.value = false
  }
})

function selectJournalDate(key) {
  selectedJournalKey.value = selectedJournalKey.value === key ? '' : key
}
</script>

<style scoped>
.year-journal-section {
  margin-top: 2.5rem;
  padding-top: 2rem;
  border-top: 1px solid var(--faint2);
}
.year-journal-head {
  margin-bottom: 1rem;
}
.year-journal-kicker {
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: .12em;
  text-transform: uppercase;
  color: var(--muted);
  margin-bottom: 6px;
}
.year-journal-title {
  font-size: 1.1rem;
  font-weight: 700;
  color: var(--dark);
  letter-spacing: -.02em;
}
.year-journal-toolbar {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-bottom: 1rem;
}
.year-journal-search {
  width: 100%;
  padding: 10px 14px;
  border: 1px solid var(--faint);
  border-radius: 10px;
  background: color-mix(in srgb, var(--surface) 96%, var(--bg));
  font-family: var(--font);
  font-size: 13px;
  color: var(--dark);
  outline: none;
  transition: border-color .15s;
}
.year-journal-search:focus {
  border-color: color-mix(in srgb, var(--mid) 40%, var(--surface));
}
.year-journal-search::placeholder { color: var(--muted); }
.year-journal-filters {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}
.year-journal-filter-btn {
  padding: 6px 12px;
  border: 1px solid var(--faint);
  border-radius: 999px;
  background: var(--surface);
  color: var(--mid);
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: .06em;
  cursor: pointer;
  transition: all .12s;
}
.year-journal-filter-btn:hover {
  border-color: color-mix(in srgb, var(--mid) 40%, var(--surface));
  color: var(--dark);
}
.year-journal-filter-btn.active {
  background: var(--dark);
  border-color: var(--dark);
  color: var(--bg);
}
.year-journal-month-select {
  margin-left: auto;
  padding: 6px 10px;
  border: 1px solid var(--faint);
  border-radius: 8px;
  background: var(--surface);
  color: var(--mid);
  font-family: var(--mono);
  font-size: 10px;
  cursor: pointer;
}
.year-journal-timeline {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.year-journal-card {
  border: 1px solid var(--faint);
  border-radius: 14px;
  background: color-mix(in srgb, var(--surface) 96%, var(--bg));
  overflow: hidden;
  transition: border-color .12s;
}
.year-journal-card.active {
  border-color: color-mix(in srgb, var(--dark) 24%, var(--faint));
}
.year-journal-card-head {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 100%;
  padding: 14px 16px;
  border: none;
  background: transparent;
  text-align: left;
  cursor: pointer;
  transition: background .12s;
}
.year-journal-card-head:hover {
  background: var(--faint2);
}
.year-journal-card-date {
  font-family: var(--mono);
  font-size: 11px;
  letter-spacing: .04em;
  color: var(--dark);
  font-weight: 600;
}
.year-journal-card-preview {
  font-size: 13px;
  color: var(--mid);
  line-height: 1.7;
  white-space: pre-wrap;
  word-break: break-word;
}
.year-journal-card-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 0 16px 16px;
  border-top: 1px solid var(--faint2);
}
.year-journal-card-content {
  margin-top: 12px;
  font-size: 13px;
  color: var(--text);
  line-height: 1.7;
  white-space: pre-wrap;
  word-break: break-word;
}
.year-journal-empty {
  padding: 28px 18px;
  border: 1px dashed var(--faint);
  border-radius: 14px;
  font-size: 12px;
  color: var(--muted);
  line-height: 1.7;
  text-align: center;
}
.review-save-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 14px;
}
.review-manual-hint {
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: .08em;
  color: var(--muted);
  text-transform: uppercase;
}

.journal-results { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 12px; font-size: 13px; }
.journal-results button, [role=alert] button {
  min-height: 44px;
  padding: 0 12px;
  border-radius: 8px;
  border: 1px solid var(--faint);
  color: var(--dark);
  background: var(--surface);
  cursor: pointer;
}
@media (max-width: 760px), (pointer: coarse) {
  .year-journal-filters { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; }
  .year-journal-filter-btn, .year-journal-month-select {
    min-height: 44px;
    padding: 4px;
    margin: 0;
    width: 100%;
    font-size: 12px;
    letter-spacing: 0;
  }
  .year-journal-search { font-size: 16px; min-height: 44px; }
  .year-journal-card-date, .year-journal-card-content { font-size: 14px; }
}
</style>
