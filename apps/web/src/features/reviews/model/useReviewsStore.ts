import { businessNow } from '@/shared/clock/businessTime';
import type { WeeklySummaryResponse } from '@plainlist/shared';
import { VISIBLE_CLOSED_WEEK_LIMIT } from '@/features/chatgpt-activity/selectVisibleClosedWeeks';
import { defineStore } from 'pinia';
import { ref } from 'vue';
import { toDateKey } from '@plainlist/shared';
import { useApi } from '@/shared/api/useApi';
import type { ReviewEntry } from './dailyReviewSession';

export type ReviewPreview = { dateKey: string; preview: string; matches: boolean; version: number };

const validVersion = (version: number) => Number.isSafeInteger(version) && version > 0;

export const useReviewsStore = defineStore('reviews', () => {
  const { get, post, put } = useApi();
  const entries = ref<Record<string, ReviewEntry>>({});
  const savedReview = ref<(ReviewEntry & { dateKey: string }) | null>(null);
  let generation = 0;

  function remember(day: string, entry: ReviewEntry) {
    if (!entries.value[day] || entries.value[day].version < entry.version) {
      entries.value[day] = entry;
    }
  }

  function versionOf(day: string): number | undefined {
    return entries.value[day]?.version;
  }

  async function fetchIndex(from: string, to: string, query: string, signal?: AbortSignal) {
    if (from > to) return [];
    const result = await post<ReviewPreview[]>('/reviews/index', { from, to, query }, signal);
    if (!Array.isArray(result) || result.some(row => !validVersion(row?.version))) {
      throw new Error('无法读取带版本的日记索引，请检查服务版本。');
    }
    return result;
  }

  async function fetchRange(from: string, to: string, minimum = 0) {
    if (from > to) return;
    const owner = generation;
    const data = await get<{ entries: Record<string, ReviewEntry> }>(
      '/reviews?from=' + from + '&to=' + to + '&versioned=1',
    );
    if (owner !== generation) return;
    // An old API returns a string map. Even an empty map must not confer
    // permission to create a diary using a blind write on that API.
    if (!data?.entries || typeof data.entries !== 'object' || Array.isArray(data.entries)) {
      throw new Error('请升级服务端后再读取日记。');
    }
    const rows = Object.entries(data.entries);
    for (const [day, row] of rows) {
      if (day < from || day > to || !validVersion(row?.version) || typeof row.content !== 'string') {
        throw new Error('日记数据无效，请重试。');
      }
    }
    if (from === to) {
      const received = data.entries[from] ?? { content: '', version: 0 };
      if (Math.max(received.version, versionOf(from) ?? 0) < minimum) {
        throw new Error('日记版本落后于摘要，请重试。');
      }
      remember(from, received);
    } else {
      for (const [day, row] of rows) remember(day, row);
    }
  }

  async function readDay(day: string) {
    const owner = generation;
    await fetchRange(day, day);
    if (owner !== generation || !entries.value[day]) throw new Error('日记读取已取消。');
    return entries.value[day];
  }

  async function ensureReview(day: string, expectedVersion?: number) {
    if (expectedVersion !== undefined && expectedVersion === versionOf(day)) return;
    await fetchRange(day, day, expectedVersion);
  }

  async function fetchYear(year: number) {
    const today = businessNow();
    const end = new Date(year, 11, 31);
    const capped = end > today ? today : end;
    await fetchRange(`${year}-01-01`, toDateKey(capped));
  }

  // Only the caller knows which copy the user saw. Never substitute the
  // calendar's latest version for an older editor's version.
  async function persist(dateKey: string, content: string, version: number): Promise<ReviewEntry> {
    if (!Number.isSafeInteger(version) || version < 0) throw new Error('请先读取日记。');
    const owner = generation;
    const ack = await put<{ ok: true; version: number }>('/reviews/' + dateKey, { content, version });
    if (owner !== generation || !ack?.ok || ack.version !== version + 1) {
      throw new Error('未能确认保存的日记版本。');
    }
    const written = { content, version: ack.version };
    remember(dateKey, written);
    if (versionOf(dateKey) === written.version) savedReview.value = { dateKey, ...written };
    return written;
  }

  function getReview(dateKey: string): string {
    return entries.value[dateKey]?.content ?? '';
  }

  async function fetchWeeklySummary() {
    return get<WeeklySummaryResponse>('/reviews/weekly-summary');
  }

  async function fetchWeeklyHistory() {
    return get<{
      weekly: Array<{
        weekStart: string;
        weekEnd: string;
        narrativeMarkdown?: string;
        content?: WeeklySummaryResponse['content'];
        provider?: string | null;
        model?: string | null;
      }>;
    }>('/reviews/weekly-history?limit=' + VISIBLE_CLOSED_WEEK_LIMIT);
  }

  function clear() {
    generation++;
    savedReview.value = null;
    entries.value = {};
  }

  return {
    entries, versionOf, readDay,
    fetchIndex,
    ensureReview,
    savedReview,
    fetchRange,
    fetchYear,
    persist,
    restore: persist,
    getReview,
    fetchWeeklySummary,
    fetchWeeklyHistory,
    clear,
  };
});
