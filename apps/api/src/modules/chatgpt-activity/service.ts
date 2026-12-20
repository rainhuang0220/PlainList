import {
  archiveIssueSchema, chatgptActivityProgressSchema, syncStateSchema,
  chatgptActivityReconcileSchema,
  dateKeySchema, createReviewClock, normalizeWeekStart, shiftDateKey, reviewWindowFor,
  DEFAULT_HISTORICAL_START_DATE,
  type AuthenticatedUser,
  type ChatgptActivityConnectionView,
  type ChatgptConnectionDisplayState,
} from '@plainlist/shared';
import { decodeJson } from '../../db/json';
import { withTransaction } from '../../db/transaction';
import { env } from '../../config/env';
import { invalidateReviewDates } from '../reviews/invalidateReviewDates';
import { pool } from '../../db/pool';
import { resolveAiConfigForUser } from '../ai-intake/settings';
import { aiProviderConfigured, chatComplete } from '../ai-shared/llm';
import { composeDailyJournal, type DailyFallbackReason } from './dailyCompose';
import { normalizeDailyFacts } from './dailyNormalize';
import { assertedSummary, isCompleteSemanticFact } from './semanticFact';
import {
  DAILY_JOURNAL_SOURCE_VERSION,
  renderChatgptDailyJournal,
  type ChatgptJournalFact,
} from './journal';

const clock = createReviewClock({ timezone: env.APP_TIME_ZONE });

function dateValue(value: unknown): string {
  if (value instanceof Date) {
    return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
  }
  return String(value).slice(0, 10);
}

export function chatgptConnectionDisplayState(input: {
  status: string;
  viaDesktop: boolean;
  journalCount: number;
  checked: number;
  processed?: number;
  lastSyncedAt?: string | null;
}): ChatgptConnectionDisplayState {
  if (!input.viaDesktop && input.status !== 'connected' && input.status !== 'paused') {
    return 'not_connected';
  }
  if (input.journalCount > 0) return 'ready';
  if (input.checked <= 0) return 'waiting_archive';
  const processed = input.processed ?? 0;
  const syncedAt = input.lastSyncedAt ? Date.parse(input.lastSyncedAt) : NaN;
  const recentlySynced = Number.isFinite(syncedAt) && Date.now() - syncedAt < 10 * 60 * 1000;
  if (recentlySynced && processed > 0 && processed < input.checked) return 'bootstrapping';
  return 'no_activity';
}

async function journalStats(userId: number) {
  const [rows] = await pool.query(
    `SELECT COUNT(*) AS journal_count, MIN(journal_date) AS earliest, MAX(journal_date) AS latest,
       (SELECT composition_mode FROM chatgpt_daily_journals
        WHERE user_id = ? AND source_type = 'chatgpt-local-sync' AND status IN ('ready', 'final')
        ORDER BY generated_at DESC, journal_date DESC LIMIT 1) AS last_method
     FROM chatgpt_daily_journals
     WHERE user_id = ? AND source_type = 'chatgpt-local-sync' AND status IN ('ready', 'final')
       AND journal_date >= ?`,
    [userId, userId, DEFAULT_HISTORICAL_START_DATE],
  );
  const row = Array.isArray(rows) ? rows[0] as { last_method?: ChatgptActivityConnectionView['lastActivityMethod']; journal_count?: number; earliest?: unknown; latest?: unknown } : null;
  return {
    lastActivityMethod: row?.last_method ?? 'unknown' as const,
    journalCount: Number(row?.journal_count ?? 0),
    earliestJournalDate: row?.earliest ? dateValue(row.earliest) : null,
    latestJournalDate: row?.latest ? dateValue(row.latest) : null,
  };
}

// Only an explicit library transition may advance the generation. MySQL
// evaluates assignments left to right, so the comparison key is updated last.
async function transitionConnection(userId: number, state: 'enabled' | 'paused' | 'disabled', generation: number) {
  await pool.query(
    `INSERT INTO chatgpt_activity_connections (user_id, source_type, connection_status, sync_state, generation)
     VALUES (?, 'chatgpt-local-sync', ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       connection_status = IF(generation < VALUES(generation), VALUES(connection_status), connection_status),
       sync_state = IF(generation < VALUES(generation), VALUES(sync_state), sync_state),
       issue_codes = IF(generation < VALUES(generation), NULL, issue_codes),
       report_sequence = IF(generation < VALUES(generation), 0, report_sequence),
       generation = GREATEST(generation, VALUES(generation))`,
    [userId, state === 'enabled' ? 'connected' : state === 'paused' ? 'paused' : 'unavailable',
      state === 'enabled' ? 'processing' : state, generation],
  );
}

export async function reportChatgptActivityProgress(user: AuthenticatedUser, payload: unknown) {
  const input = chatgptActivityProgressSchema.parse(payload);
  if (input.generation && !('sequence' in input)) {
    if (input.syncState !== 'enabled' && input.syncState !== 'paused' && input.syncState !== 'disabled') {
      throw Object.assign(new Error('invalid connection transition'), { status: 400 });
    }
    await transitionConnection(user.id, input.syncState, input.generation);
  } else if ('sequence' in input && input.sequence && input.generation) {
    if (input.syncState === 'paused' || input.syncState === 'disabled') {
      throw Object.assign(new Error('invalid progress state'), { status: 400 });
    }
    const counters = 'checked' in input;
    const state = input.syncState ?? 'complete';
    await pool.query(
      `UPDATE chatgpt_activity_connections SET sync_state = ?, issue_codes = ?, report_sequence = ?
         ${counters ? ', checked_count = ?, changed_count = ?, skipped_count = ?' : ''}
         ${counters && state !== 'processing' ? ', last_synced_at = CURRENT_TIMESTAMP(3)' : ''}
       WHERE user_id = ? AND source_type = 'chatgpt-local-sync' AND connection_status = 'connected'
         AND generation = ? AND report_sequence < ?`,
      [state, JSON.stringify(input.issues ?? []), input.sequence,
        ...(counters ? [input.checked, input.processed ?? input.changed, input.skipped] : []),
        user.id, input.generation, input.sequence],
    );
  } else {
    // Legacy clients cannot prove a resume. Allow their initial reports, but
    // never allow an unordered batch to reverse a pause, disconnect or upgrade.
    const control = input.syncState === 'paused' || input.syncState === 'disabled';
    const accept = control ? "generation = 0 AND COALESCE(sync_state, '') <> 'disabled'"
      : "generation = 0 AND connection_status <> 'paused' AND COALESCE(sync_state, '') NOT IN ('paused','disabled')";
    const state = input.syncState ?? 'complete';
    const status = state === 'paused' ? 'paused' : state === 'disabled' ? 'unavailable' : 'connected';
    const counters = 'checked' in input;
    await pool.query(
      `INSERT INTO chatgpt_activity_connections (user_id, source_type, connection_status, sync_state
         ${counters ? ', checked_count, changed_count, skipped_count, last_synced_at' : ''})
       VALUES (?, 'chatgpt-local-sync', ?, ? ${counters ? ", ?, ?, ?, IF(? = 'processing', NULL, CURRENT_TIMESTAMP(3))" : ''})
       ON DUPLICATE KEY UPDATE
         ${counters ? `checked_count = IF(${accept}, VALUES(checked_count), checked_count),
           changed_count = IF(${accept}, VALUES(changed_count), changed_count),
           skipped_count = IF(${accept}, VALUES(skipped_count), skipped_count),
           last_synced_at = IF(${accept}, COALESCE(VALUES(last_synced_at), last_synced_at), last_synced_at),` : ''}
         connection_status = IF(${accept}, VALUES(connection_status), connection_status),
         sync_state = IF(${accept}, VALUES(sync_state), sync_state)`,
      [user.id, status, state, ...(counters ? [input.checked, input.processed ?? input.changed, input.skipped, state] : [])],
    );
  }
  return getChatgptActivityConnection(user);
}

interface SemanticFactPayload {
  topic?: string;
  status?: 'completed' | 'progress' | 'planned' | 'discussed';
  summary?: string;
  dateKey?: string;
  sourceConversationId?: string;
}

function parseCompactPayload(value: unknown): { dailySemanticFacts: SemanticFactPayload[] } {
  let parsed = value;
  if (typeof parsed === 'string') {
    try { parsed = JSON.parse(parsed); } catch { return { dailySemanticFacts: [] }; }
  }
  const items = (parsed as { dailySemanticFacts?: unknown } | null)?.dailySemanticFacts;
  const dailySemanticFacts = Array.isArray(items) ? items.filter(item =>
    typeof item?.summary === 'string' && typeof item?.topic === 'string'
    && (!item.dateKey || dateKeySchema.safeParse(item.dateKey).success)) : [];
  return { dailySemanticFacts };
}

function outputStateFor(status: SemanticFactPayload['status']): string {
  if (status === 'completed') return 'produced';
  if (status === 'progress') return 'partial';
  return 'unknown';
}

function categoryFor(status: SemanticFactPayload['status']): string {
  if (status === 'planned') return 'planning';
  if (status === 'discussed') return 'research';
  if (status === 'progress') return 'engineering';
  return 'engineering';
}

function semanticFactsFromPayloads(rows: unknown[], date: string): ChatgptJournalFact[] {
  const facts: ChatgptJournalFact[] = [];
  const seen = new Set<string>();
  for (const raw of rows) {
    const row = raw as { id: number; compact_payload?: unknown };
    const sourceId = Number(row.id);
    const payload = parseCompactPayload(row.compact_payload);
    const semantic = (payload.dailySemanticFacts || []).filter((item) => (
      item.summary
      && isCompleteSemanticFact(item.summary)
      && (!item.dateKey || item.dateKey === date)
    ));
    semantic.forEach((item, index) => {
      const summary = assertedSummary(String(item.summary), item.status);
      const key = summary.replace(/\s+/g, '');
      if (!key || seen.has(key)) return;
      seen.add(key);
      facts.push({
        id: sourceId * 100 + index,
        sourceId,
        category: categoryFor(item.status),
        title: summary,
        summary,
        outputState: outputStateFor(item.status),
        topic: item.topic,
      });
    });
  }
  return facts;
}

function semanticDatesFromPayloads(rows: unknown[]): string[] {
  const dates = new Set<string>();
  for (const raw of rows) {
    const payload = parseCompactPayload((raw as { compact_payload?: unknown }).compact_payload);
    for (const item of payload.dailySemanticFacts || []) {
      if (item.dateKey) dates.add(item.dateKey);
    }
  }
  return [...dates].sort();
}

async function chatgptSourcePayloads(userId: number, date?: string) {
  const [rows] = await pool.query(
    `SELECT s.id, s.compact_payload FROM activity_sources s
     ${date ? 'JOIN activity_source_dates d ON d.user_id = s.user_id AND d.source_id = s.id AND d.date_key = ?' : ''}
     WHERE s.user_id = ? AND s.source_type = 'chatgpt-local-sync' AND s.status = 'active' ORDER BY s.id`,
    date ? [date, userId] : [userId],
  );
  return Array.isArray(rows) ? rows : [];
}

async function composeMarkdown(userId: number, date: string, facts: ChatgptJournalFact[], tryModel: boolean) {
  const input = normalizeDailyFacts(date, facts);
  if (!tryModel) return composeDailyJournal(input, { tryModel: false });
  try {
    const config = await resolveAiConfigForUser(userId);
    if (!aiProviderConfigured(config)) return composeDailyJournal(input, { tryModel: false });
    return await composeDailyJournal(input, {
      tryModel: true,
      complete: async (request) => {
        const result = await chatComplete(config, {
          system: request.system,
          user: request.user,
          temperature: 0.2,
          maxTokens: 400,
        });
        return result.text;
      },
    });
  } catch {
    return composeDailyJournal(input, { tryModel: false });
  }
}

async function persistDailyJournal(
  user: AuthenticatedUser,
  date: string,
  options: { status: 'ready' | 'final'; presentationOnly: boolean; tryModel: boolean },
) {
  type Revision = { revision: string; needs_journal: number };
  const revisionSql = 'SELECT revision, needs_journal FROM activity_recompute_queue WHERE user_id = ? AND date_key = ?';
  const [rows] = await pool.query(revisionSql, [user.id, date]);
  const before = (rows as Revision[])[0];
  if (before && !before.needs_journal && !options.presentationOnly) {
    if (options.status === 'final') {
      await pool.query(`UPDATE chatgpt_daily_journals SET status = 'final'
        WHERE user_id = ? AND journal_date = ? AND source_type = 'chatgpt-local-sync' AND status = 'ready'`, [user.id, date]);
    }
    return null;
  }
  const facts = semanticFactsFromPayloads(await chatgptSourcePayloads(user.id, date), date);
  const journal = renderChatgptDailyJournal(date, facts);
  const composed = journal.summaryMarkdown ? await composeMarkdown(user.id, date, facts, options.tryModel) : null;
  return withTransaction(async db => {
    const [locked] = await db.query(revisionSql + ' FOR UPDATE', [user.id, date]);
    const after = (locked as Revision[])[0];
    if (before?.revision !== after?.revision || before?.needs_journal !== after?.needs_journal) return null;
    if (composed?.text) {
      const method = composed.compositionMode === 'model' ? 'model'
        : composed.providerCalled ? 'model_fallback' : 'deterministic_local';
      await db.query(
        `INSERT INTO chatgpt_daily_journals
          (user_id, journal_date, source_type, status, summary_markdown, activity_count, conversation_count,
           source_version, generated_at, composition_mode)
         VALUES (?, ?, 'chatgpt-local-sync', ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, ?)
         ON DUPLICATE KEY UPDATE status = VALUES(status), summary_markdown = VALUES(summary_markdown),
           activity_count = VALUES(activity_count), conversation_count = VALUES(conversation_count),
           source_version = VALUES(source_version), generated_at = CURRENT_TIMESTAMP, composition_mode = VALUES(composition_mode)`,
        [user.id, date, options.status, composed.text, journal.activityCount, journal.conversationCount,
          DAILY_JOURNAL_SOURCE_VERSION, method],
      );
    } else {
      await db.query('DELETE FROM chatgpt_daily_journals WHERE user_id = ? AND journal_date = ? AND source_type = ?',
        [user.id, date, 'chatgpt-local-sync']);
    }
    if (!options.presentationOnly || before?.needs_journal) {
      await invalidateReviewDates(db, user.id, [date]);
      // A late first journal may introduce a historical week with no snapshot.
      // Queue that window in the same transaction instead of generating today's review.
      const today = clock.currentDateKey();
      if (composed?.text && date < today) {
        const close = shiftDateKey(normalizeWeekStart(date), 7);
        const window = reviewWindowFor(close < today ? close : today);
        await db.query(`INSERT INTO weekly_review_snapshots
          (user_id, review_as_of_date, window_start_date, window_end_date, status, error_message)
          VALUES (?, ?, ?, ?, 'pending', 'source_changed')
          ON DUPLICATE KEY UPDATE review_as_of_date = VALUES(review_as_of_date)`,
        [user.id, window.reviewAsOfDate, window.windowStartDate, window.windowEndDate]);
      }
    }
    if (before?.needs_journal) {
      await db.query('UPDATE activity_recompute_queue SET needs_journal = 0 WHERE user_id = ? AND date_key = ? AND revision = ?',
        [user.id, date, before.revision]);
    }
    return composed?.text ? {
      date, status: options.status, activityCount: journal.activityCount, conversationCount: journal.conversationCount,
      compositionMode: composed.compositionMode, providerCalled: composed.providerCalled, fallbackReason: composed.fallbackReason,
    } : null;
  });
}

export async function recomposeHistoricalDailyJournals(user: AuthenticatedUser, options?: { tryModel?: boolean }) {
  const [dateRows] = await pool.query(
    `SELECT DISTINCT f.date_key FROM activity_source_dates f
     INNER JOIN activity_sources s ON s.id = f.source_id
     WHERE f.user_id = ? AND s.user_id = ? AND s.source_type = 'chatgpt-local-sync' AND s.status = 'active'
       AND f.date_key >= ?
     ORDER BY f.date_key`,
    [user.id, user.id, DEFAULT_HISTORICAL_START_DATE],
  );
  const payloads = await chatgptSourcePayloads(user.id);
  const dates = new Set<string>([
    ...(Array.isArray(dateRows) ? dateRows.map((row) => dateValue((row as { date_key: string }).date_key)) : []),
    ...semanticDatesFromPayloads(payloads),
  ]);
  let upgraded = 0;
  let failed = 0;
  const compositionMode = { model: 0, fallback: 0 };
  const fallbackReasons: Record<DailyFallbackReason, number> = {
    provider_error: 0,
    timeout: 0,
    '429': 0,
    invalid_output: 0,
    validator_reject: 0,
    empty_output: 0,
    other: 0,
  };
  for (const date of [...dates].sort()) {
    if (date < DEFAULT_HISTORICAL_START_DATE) continue;
    try {
      const written = await persistDailyJournal(user, date, {
        status: date < clock.currentDateKey() ? 'final' : 'ready',
        presentationOnly: true,
        tryModel: options?.tryModel !== false,
      });
      if (written) {
        upgraded += 1;
        compositionMode[written.compositionMode] += 1;
        if (written.compositionMode === 'fallback' && written.fallbackReason) {
          fallbackReasons[written.fallbackReason] += 1;
        }
      }
    } catch {
      failed += 1;
    }
  }
  return {
    journalCount: upgraded,
    upgraded,
    failed,
    sourceVersion: DAILY_JOURNAL_SOURCE_VERSION,
    compositionMode,
    fallbackReasons,
  };
}

/** @deprecated use recomposeHistoricalDailyJournals — kept for existing tests during the cutover */
export async function recomposeStaleChatgptDailyJournals(user: AuthenticatedUser) {
  const result = await recomposeHistoricalDailyJournals(user, { tryModel: false });
  return { updated: result.upgraded };
}

async function pendingJournalDates(userId: number) {
  const [rows] = await pool.query(
    'SELECT date_key FROM activity_recompute_queue WHERE user_id = ? AND needs_journal = 1 ORDER BY date_key',
    [userId],
  );
  return (rows as Array<{ date_key: string }>).map(row => dateValue(row.date_key));
}

// Recovery must not update the connection timestamp or report a desktop sync.
export async function refreshExcludedDay(user: AuthenticatedUser, date: string) {
  if (date < DEFAULT_HISTORICAL_START_DATE) return;
  await persistDailyJournal(user, date, {
    status: date < clock.currentDateKey() ? 'final' : 'ready', presentationOnly: false, tryModel: false,
  });
}

export async function recoverPendingJournals(user: AuthenticatedUser) {
  const dates = await pendingJournalDates(user.id);
  const today = clock.currentDateKey();
  for (const date of dates) {
    await persistDailyJournal(user, date, {
      status: date < today ? 'final' : 'ready', presentationOnly: false, tryModel: dates.length <= 7,
    });
  }
}

export async function reconcileChatgptActivity(user: AuthenticatedUser, payload: unknown) {
  const input = chatgptActivityReconcileSchema.parse(payload);
  const dates = new Set(input.affectedDates.filter((date) => date >= DEFAULT_HISTORICAL_START_DATE));
  for (const date of await pendingJournalDates(user.id)) dates.add(date);
  if (input.historicalBootstrap) {
    const [historicalRows] = await pool.query(
      `SELECT DISTINCT f.date_key FROM activity_source_dates f
       INNER JOIN activity_sources s ON s.id = f.source_id
       WHERE f.user_id = ? AND s.user_id = ? AND s.source_type = 'chatgpt-local-sync' AND s.status = 'active'
         AND f.date_key >= ?
       ORDER BY f.date_key`,
      [user.id, user.id, DEFAULT_HISTORICAL_START_DATE],
    );
    for (const row of Array.isArray(historicalRows) ? historicalRows : []) dates.add(dateValue((row as any).date_key));
  }
  const journals: Array<{ date: string; status: 'ready' | 'final'; activityCount: number; conversationCount: number }> = [];
  const tryModel = !input.presentationOnly && dates.size <= 7;

  for (const date of [...dates].sort()) {
    if (date < DEFAULT_HISTORICAL_START_DATE) continue;
    const written = await persistDailyJournal(user, date, {
      status: input.finalizeThrough && date <= input.finalizeThrough ? 'final' : 'ready',
      presentationOnly: Boolean(input.presentationOnly),
      tryModel,
    });
    if (written) journals.push(written);
  }

  return { journals };
}

export async function listChatgptDailyJournals(user: AuthenticatedUser, rawFrom: string, rawTo: string) {
  const from = dateKeySchema.parse(rawFrom);
  const to = dateKeySchema.parse(rawTo);
  if (from > to) throw Object.assign(new Error('invalid journal range'), { status: 400 });
  const [rows] = await pool.query(
    `SELECT journal_date, summary_markdown, activity_count, conversation_count, status, generated_at, updated_at
     FROM chatgpt_daily_journals
     WHERE user_id = ? AND source_type = 'chatgpt-local-sync' AND journal_date BETWEEN ? AND ? AND status IN ('ready', 'final')
     ORDER BY journal_date DESC`,
    [user.id, from, to],
  );
  return (Array.isArray(rows) ? rows : []).map((row) => ({
    date: dateValue((row as any).journal_date),
    summaryMarkdown: String((row as any).summary_markdown),
    activityCount: Number((row as any).activity_count),
    conversationCount: Number((row as any).conversation_count),
    status: String((row as any).status),
    generatedAt: (row as any).generated_at ? new Date((row as any).generated_at).toISOString() : null,
    updatedAt: new Date((row as any).updated_at).toISOString(),
  }));
}

export async function getChatgptActivityConnection(user: AuthenticatedUser): Promise<ChatgptActivityConnectionView> {
  const [rows] = await pool.query(
    `SELECT connection_status, last_synced_at, checked_count, changed_count, skipped_count, sync_state, generation, issue_codes, updated_at
     FROM chatgpt_activity_connections WHERE user_id = ? AND source_type = 'chatgpt-local-sync' LIMIT 1`,
    [user.id],
  );
  const stats = await journalStats(user.id);
  const row = Array.isArray(rows) ? rows[0] as any : null;
  if (!row) {
    return {
      status: 'not_connected',
      generation: 0,
      viaDesktop: false,
      lastSyncedAt: null,
      lastActivityMethod: stats.lastActivityMethod,
      journalCount: stats.journalCount,
      earliestJournalDate: stats.earliestJournalDate,
      latestJournalDate: stats.latestJournalDate,
      historicalStartDate: DEFAULT_HISTORICAL_START_DATE,
      displayState: chatgptConnectionDisplayState({
        status: 'not_connected', viaDesktop: false, journalCount: stats.journalCount, checked: 0,
      }),
    };
  }
  let syncState = syncStateSchema.safeParse(row.sync_state).data;
  if (!syncState && ['paused', 'unavailable'].includes(row.connection_status)) syncState = row.connection_status;
  if (syncState === 'processing' && Date.now() - new Date(row.updated_at).getTime() > 10 * 60_000) {
    syncState = 'partial';
  }
  if (row.connection_status === 'paused') syncState = 'paused';
  const status = syncState === 'disabled' || syncState === 'paused' ? 'not_connected' : 'connected';
  const checked = Number(row.checked_count);
  const changed = Number(row.changed_count);
  const lastSyncedAt = row.last_synced_at ? new Date(row.last_synced_at).toISOString() : null;
  return {
    status,
    generation: Number(row.generation ?? 0),
    issues: decodeJson(archiveIssueSchema.array(), row.issue_codes) ?? [],
    syncState,
    viaDesktop: status === 'connected',
    lastSyncedAt,
    checked,
    changed,
    skipped: Number(row.skipped_count),
    processed: changed,
    lastActivityMethod: stats.lastActivityMethod,
    journalCount: stats.journalCount,
    earliestJournalDate: stats.earliestJournalDate,
    latestJournalDate: stats.latestJournalDate,
    historicalStartDate: DEFAULT_HISTORICAL_START_DATE,
    displayState: chatgptConnectionDisplayState({
      status,
      viaDesktop: status === 'connected',
      journalCount: stats.journalCount,
      checked,
      processed: changed,
      lastSyncedAt,
    }),
  };
}
