import type { ChatgptActivityConnectionView } from '@plainlist/shared';
import { defineStore } from 'pinia';
import { ref, watch } from 'vue';
import { useAuthStore } from '@/features/auth/model/useAuthStore';
import { useUserProfileStore } from '@/features/user-profile/model/useUserProfileStore';
import { useApi } from '@/shared/api/useApi';

// Older Android WebViews support AbortSignal but lack throwIfAborted().
function checkSession(signal: AbortSignal) {
  if (signal.aborted) throw signal.reason ?? new DOMException('Session changed', 'AbortError');
}

export interface ChatgptSourceDay { id: number; date: string; summaries: string[] }

export interface ChatgptDailyJournal {
  date: string; summaryMarkdown: string; activityCount: number; conversationCount: number;
  status: 'dirty' | 'ready' | 'final' | 'failed'; generatedAt: string | null; updatedAt: string;
}

export const useChatgptActivityStore = defineStore('chatgpt-activity', () => {
  const auth = useAuthStore();
  const profile = useUserProfileStore();
  const { get, del } = useApi();
  let exclusions = 0;
  const journals = ref<Record<string, ChatgptDailyJournal>>({});
  const emptyConnection = (): ChatgptActivityConnectionView => ({
    status: 'not_connected',
    viaDesktop: false,
    lastSyncedAt: null,
    journalCount: 0,
    earliestJournalDate: null,
    latestJournalDate: null,
    historicalStartDate: '2026-08-01',
    displayState: 'not_connected',
  });
  const connection = ref(emptyConnection());
  const connectionError = ref(false);
  let connectionRead = 0;
  watch(() => auth.sessionVersion, () => {
    connectionRead++;
    connectionError.value = false;
    journals.value = {};
    connection.value = emptyConnection();
  }, { flush: 'sync' });

  async function fetchSourceDays(date: string) {
    return get<ChatgptSourceDay[]>('/chatgpt-activity/sources?date=' + encodeURIComponent(date));
  }

  async function excludeSourceDay(source: ChatgptSourceDay) {
    const signal = auth.sessionSignal;
    await del(`/chatgpt-activity/sources/${source.id}/days/${source.date}`);
    checkSession(signal);
    profile.invalidateSuggestions();
    exclusions++;
    delete journals.value[source.date];
  }

  async function fetchRange(from: string, to: string) {
    const previousExclusions = exclusions;
    const signal = auth.sessionSignal;
    const rows = await get<ChatgptDailyJournal[]>(`/chatgpt-activity/journals?from=${from}&to=${to}`);
    checkSession(signal);
    if (previousExclusions !== exclusions) return [];
    const next = { ...journals.value };
    for (const date of Object.keys(next)) {
      if (date >= from && date <= to) delete next[date];
    }
    for (const row of rows) next[row.date] = row;
    journals.value = next;
    return rows;
  }
  async function fetchConnection() {
    const signal = auth.sessionSignal;
    const read = ++connectionRead;
    try {
      const value = await get<ChatgptActivityConnectionView>('/chatgpt-activity/connection');
      checkSession(signal);
      if (read === connectionRead) {
        connection.value = value;
        connectionError.value = false;
      }
      return connection.value;
    } catch (error) {
      if (read === connectionRead && !signal.aborted) connectionError.value = true;
      throw error;
    }
  }
  return { journals, connection, connectionError, fetchRange, fetchConnection, fetchSourceDays, excludeSourceDay };
});
