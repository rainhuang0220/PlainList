import { dateKeySchema, canonicalHash, type AuthenticatedUser } from '@plainlist/shared';
import { stringArray } from '../activity-knowledge/content';
import { withTransaction } from '../../db/transaction';
import { readSourceDates, replaceSourceDates } from '../activity-knowledge/sourceDates';
import { isCompleteSemanticFact } from './semanticFact';

export interface ImportedDailySemanticFact {
  topic: string;
  status: 'completed' | 'progress' | 'planned' | 'discussed';
  summary: string;
  dateKey: string;
  occurredAt?: string;
  sourceConversationId?: string;
}

function parsePayload(value: unknown): Record<string, unknown> {
  if (!value) return {};
  if (typeof value === 'string') {
    try { return JSON.parse(value) as Record<string, unknown>; } catch { return {}; }
  }
  if (typeof value === 'object') return { ...(value as Record<string, unknown>) };
  return {};
}

export async function importDailySemanticFacts(
  user: AuthenticatedUser,
  factsByConversation: Record<string, ImportedDailySemanticFact[]>,
): Promise<{ updated: number; skipped: number }> {
  let updated = 0;
  let skipped = 0;
  for (const [conversationId, facts] of Object.entries(factsByConversation)) {
    const usable = facts.filter((fact) => dateKeySchema.safeParse(fact.dateKey).success && isCompleteSemanticFact(fact.summary));
    if (!usable.length) {
      skipped += 1;
      continue;
    }
    const changed = await withTransaction(async db => {
      const [rows] = await db.query(
        `SELECT id, compact_payload, excluded_dates FROM activity_sources
         WHERE user_id = ? AND source_type = 'chatgpt-local-sync' AND status = 'active' AND external_id = ?
         LIMIT 1 FOR UPDATE`,
        [user.id, conversationId],
      );
      const row = Array.isArray(rows) ? rows[0] as { id: number; compact_payload: unknown; excluded_dates: unknown } | undefined : undefined;
      if (!row) return false;
      const previous = await readSourceDates(db, user.id, row.id);
      const [dateRows] = await db.query('SELECT DISTINCT date_key FROM activity_facts WHERE user_id = ? AND source_id = ?', [user.id, row.id]);
      const excluded = new Set(stringArray(row.excluded_dates));
      const dates = [...(dateRows as Array<{ date_key: string }>).map(row => row.date_key), ...usable.map(fact => fact.dateKey)]
        .filter(date => !excluded.has(date)).sort();
      if (!dates.length) return false;
      const payload = parsePayload(row.compact_payload);
      payload.dailySemanticFacts = usable.map((fact) => ({
        topic: fact.topic,
        status: fact.status,
        summary: fact.summary,
        dateKey: fact.dateKey,
        occurredAt: fact.occurredAt,
        sourceConversationId: fact.sourceConversationId || conversationId,
      }));
      await db.query(
        'UPDATE activity_sources SET compact_payload = ?, date_start = ?, date_end = ?, content_hash = ? WHERE id = ? AND user_id = ?',
        [JSON.stringify(payload), dates[0], dates.at(-1), canonicalHash(payload), row.id, user.id],
      );
      await replaceSourceDates(db, user.id, row.id, dates, true, previous);
      return true;
    });
    if (changed) updated += 1;
    else skipped += 1;
  }
  return { updated, skipped };
}
