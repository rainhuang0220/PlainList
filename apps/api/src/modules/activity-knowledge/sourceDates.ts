import { randomUUID } from 'node:crypto';
import type { PoolConnection } from 'mysql2/promise';
import { DEFAULT_HISTORICAL_START_DATE, normalizeWeekStart } from '@plainlist/shared';
import { invalidateProfileCorpus } from '../user-profile/corpus';
import { invalidateReviewDates } from '../reviews/invalidateReviewDates';

export async function replaceSourceDates(
  db: PoolConnection, userId: number, sourceId: number, dates: string[], local: boolean, previous: string[],
): Promise<string[]> {
  const next = [...new Set(dates)].sort();
  await db.query('DELETE FROM activity_source_dates WHERE user_id = ? AND source_id = ?', [userId, sourceId]);
  if (next.length) {
    await db.query('INSERT INTO activity_source_dates (user_id, source_id, date_key) VALUES ?',
      [next.map(date => [userId, sourceId, date])]);
  }
  const affected = [...new Set([...previous, ...next])].sort();
  await invalidateDates(db, userId, affected, local);
  return affected;
}

export async function invalidateDates(db: PoolConnection, userId: number, affected: string[], local: boolean) {
  await invalidateProfileCorpus(db, userId);
  if (!affected.length) return;
  const weeks = [...new Set(affected.map(normalizeWeekStart))];
  const placeholders = affected.map(() => '?').join(',');
  // Keep a revision per day even after delivery. Workers compare it again after
  // model calls, so an older result can never acknowledge a newer replacement.
  await db.query(`INSERT INTO activity_recompute_queue (user_id, date_key, revision, needs_journal, needs_digest)
      VALUES ? ON DUPLICATE KEY UPDATE revision = VALUES(revision),
      needs_journal = GREATEST(needs_journal, VALUES(needs_journal)), needs_digest = 1`,
    [affected.map(date => [userId, date, randomUUID(), local && date >= DEFAULT_HISTORICAL_START_DATE ? 1 : 0, 1])]);
  await db.query(`UPDATE daily_activity_digests SET status = 'dirty', content = NULL, error_code = NULL
      WHERE user_id = ? AND date_key IN (${placeholders})`, [userId, ...affected]);
  await db.query(`UPDATE weekly_activity_intelligence SET status = 'dirty', content = NULL, error_code = NULL
      WHERE user_id = ? AND week_start IN (${weeks.map(() => '?').join(',')})`, [userId, ...weeks]);
  if (local) {
    await db.query(`UPDATE chatgpt_daily_journals SET status = 'dirty'
        WHERE user_id = ? AND journal_date IN (${placeholders}) AND source_type = 'chatgpt-local-sync'`,
      [userId, ...affected]);
    await invalidateReviewDates(db, userId, affected);
  }
}

export async function readSourceDates(db: PoolConnection, userId: number, sourceId: number): Promise<string[]> {
  const [rows] = await db.query('SELECT date_key FROM activity_source_dates WHERE user_id = ? AND source_id = ?',
    [userId, sourceId]);
  return (rows as Array<{ date_key: string }>).map(row => row.date_key);
}
