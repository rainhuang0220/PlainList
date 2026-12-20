import type { PoolConnection } from 'mysql2/promise';
import { normalizeWeekStart } from '@plainlist/shared';

type Database = Pick<PoolConnection, 'query'>;

// Clearing the old claim prevents a late completion from publishing evidence
// that has since changed or been removed.
const MARK_PENDING = `UPDATE weekly_review_snapshots
   SET status = 'pending', attempt_count = 0, claim_token = NULL, lease_expires_at = NULL,
       error_message = 'source_changed', content_json = NULL, evidence_json = NULL, evidence_hash = NULL
   WHERE user_id = ? AND `;

export async function invalidateReviewDates(db: Database, userId: number, dates: string[]): Promise<void> {
  const unique = [...new Set(dates)].sort();
  if (!unique.length) return;
  await db.query(MARK_PENDING + '(' + unique.map(() => '? BETWEEN window_start_date AND window_end_date').join(' OR ') + ')',
    [userId, ...unique]);
  const keys = [...new Set(unique.map(date => 'weekly_ai_summary:' + normalizeWeekStart(date)))];
  await db.query('DELETE FROM user_settings WHERE user_id = ? AND key_name IN (?)', [userId, keys]);
}

export async function invalidateReviewRange(db: Database, userId: number, from: string, to: string): Promise<void> {
  if (from > to) return;
  await db.query(MARK_PENDING + 'window_start_date <= ? AND window_end_date >= ?', [userId, to, from]);
  await db.query('DELETE FROM user_settings WHERE user_id = ? AND key_name BETWEEN ? AND ?',
    [userId, 'weekly_ai_summary:' + normalizeWeekStart(from), 'weekly_ai_summary:' + normalizeWeekStart(to)]);
}
