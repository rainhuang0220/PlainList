import { dateKeySchema, type AuthenticatedUser } from '@plainlist/shared';
import { z } from 'zod';
import { decodeJson } from '../../db/json';
import { pool } from '../../db/pool';
import { withTransaction } from '../../db/transaction';
import { discardUpload } from '../activity-knowledge/batches';
import { invalidateDates } from '../activity-knowledge/sourceDates';

const evidenceSchema = z.object({
  dailySemanticFacts: z.array(z.object({ dateKey: dateKeySchema, summary: z.string().max(240) })).default([]),
  localFacts: z.array(z.object({ dateKey: dateKeySchema, title: z.string().max(240) })).default([]),
});

export async function listSourceDays(user: AuthenticatedUser, rawDate: unknown) {
  const date = dateKeySchema.parse(rawDate);
  const [rows] = await pool.query(
    `SELECT s.id, s.compact_payload FROM activity_source_dates d
     JOIN activity_sources s ON s.user_id = d.user_id AND s.id = d.source_id
     WHERE d.user_id = ? AND d.date_key = ? AND s.source_type = 'chatgpt-local-sync' AND s.status = 'active'
     ORDER BY s.id`, [user.id, date]);
  return (rows as { id: number; compact_payload: unknown }[]).map(row => {
    const data = decodeJson(evidenceSchema, row.compact_payload);
    const summaries = new Set<string>();
    for (const fact of data?.dailySemanticFacts ?? []) if (fact.dateKey === date) summaries.add(fact.summary);
    for (const fact of data?.localFacts ?? []) if (fact.dateKey === date) summaries.add(fact.title);
    return { id: row.id, date, summaries: [...summaries] };
  });
}

const sourceDaySchema = z.object({ id: z.coerce.number().int().positive(), date: dateKeySchema });
export async function excludeSourceDay(user: AuthenticatedUser, params: unknown) {
  const { id, date } = sourceDaySchema.parse(params);
  await withTransaction(async db => {
    const [rows] = await db.query(
      `SELECT s.id, s.idempotency_key FROM activity_sources s
       JOIN activity_source_dates d ON s.id = d.source_id AND s.user_id = d.user_id
       WHERE s.user_id = ? AND s.id = ? AND d.date_key = ? AND s.source_type = 'chatgpt-local-sync'
         AND s.status = 'active' FOR UPDATE`, [user.id, id, date]);
    if (!Array.isArray(rows) || !rows.length) throw Object.assign(new Error('activity source not found'), { status: 404 });
    await db.query(`UPDATE activity_sources SET excluded_dates = JSON_ARRAY_APPEND(COALESCE(excluded_dates, JSON_ARRAY()), '$', ?)
                    WHERE user_id = ? AND id = ?`, [date, user.id, id]);
    await db.query('DELETE FROM activity_facts WHERE user_id = ? AND source_id = ? AND date_key = ?', [user.id, id, date]);
    await db.query('DELETE FROM activity_source_dates WHERE user_id = ? AND source_id = ? AND date_key = ?', [user.id, id, date]);
    await discardUpload(db, user.id, (rows[0] as { idempotency_key: string }).idempotency_key);
    await invalidateDates(db, user.id, [date], true);
  });
  return date;
}
