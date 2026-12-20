import type { AuthenticatedUser } from '@plainlist/shared';
import { createReviewClock, dateKeySchema, shiftDateKey, toDateKey } from '@plainlist/shared';
import { env } from '../../config/env';
import { withTransaction } from '../../db/transaction';
import { invalidateReviewDates } from './invalidateReviewDates';
import { pool } from '../../db/pool';
import type { ResultSetHeader, RowDataPacket } from 'mysql2';
import { z } from 'zod';

const clock = createReviewClock({ timezone: env.APP_TIME_ZONE });

function serviceError(status: number, message: string): Error & { status: number } {
  return Object.assign(new Error(message), { status });
}

const reviewRangeSchema = z.object({
  from: dateKeySchema,
  to: dateKeySchema,
}).refine(({ from, to }) => from <= to, 'Invalid review range');

const reviewDateSchema = z.object({
  date: dateKeySchema,
});

const reviewBodySchema = z.object({
  content: z.string().max(10000),
  version: z.number().int().min(0).max(0xffffffff).optional(),
});

const reviewIndexSchema = z.object({
  from: dateKeySchema,
  to: dateKeySchema,
  query: z.string().trim().max(10000).default(''),
}).refine(({ from, to }) => from <= to && from.slice(0, 4) === to.slice(0, 4), 'Invalid review year');

// DATE is normally a string (dateStrings). The Date fallback must use
// local time as toISOString() could shift local midnight to the prior day.
function dayKey(date: Date | string): string {
  return date instanceof Date ? toDateKey(date) : date.slice(0, 10);
}

export async function listReviewIndex(user: AuthenticatedUser, input: unknown) {
  const { from, to, query } = reviewIndexSchema.parse(input);
  // Restrict by the existing (user_id, review_date) index. A full year's
  // previews fit in one reply. Only a keyword search needs the body for matching.
  const match = query ? 'LOCATE(LOWER(?), LOWER(content)) > 0' : '1';
  const [rows] = await pool.query(
    `SELECT review_date, version, LEFT(TRIM(content), 80) AS preview, ${match} AS matches
     FROM daily_reviews WHERE user_id = ? AND review_date BETWEEN ? AND ?
       AND content REGEXP '[^[:space:]]'
     ORDER BY review_date`,
    [...(query ? [query] : []), user.id, from, to],
  );
  return (rows as Array<{ review_date: Date | string; preview: string; matches: number; version: number }>).map(row => ({
    dateKey: dayKey(row.review_date),
    version: row.version,
    preview: row.preview,
    matches: Boolean(row.matches),
  }));
}

type ReviewEntry = { content: string; version: number };

export async function listReviewEntries(user: AuthenticatedUser, query: unknown) {
  const { from, to } = reviewRangeSchema.parse(query);
  const [rows] = await pool.query<Array<RowDataPacket & ReviewEntry & { review_date: Date | string }>>(
    'SELECT review_date, content, version FROM daily_reviews WHERE user_id = ? AND review_date BETWEEN ? AND ?',
    [user.id, from, to],
  );
  const entries: Record<string, ReviewEntry> = {};
  for (const { review_date, content, version } of rows) {
    entries[dayKey(review_date)] = { content, version };
  }
  return { entries };
}

// Preserve the plain-text map expected by legacy clients and weekly summaries.
export async function listReviews(user: AuthenticatedUser, query: unknown): Promise<Record<string, string>> {
  const { entries } = await listReviewEntries(user, query);
  return Object.fromEntries(Object.entries(entries).map(([day, entry]) => [day, entry.content]));
}

export async function upsertReview(user: AuthenticatedUser, params: unknown, payload: unknown) {
  const { date } = reviewDateSchema.parse(params);
  const { content, version } = reviewBodySchema.parse(payload);

  // Today + yesterday: yesterday is a technical grace for in-flight
  // midnight flushes, not a historical-edit API.
  const today = clock.currentDateKey();
  if (date !== today && date !== shiftDateKey(today, -1)) {
    throw serviceError(403, 'review date is outside the save window');
  }

  if (version === undefined) {
    throw serviceError(428, '请升级客户端并重新读取日记后再保存。');
  }
  return withTransaction(async db => {
    const key = [user.id, date];
    let changed: boolean;
    if (version === 0) {
      // Creation is decided by the unique (user_id, review_date) constraint.
      // Never fall through to an update if another device got there first.
      try {
        await db.query(
          'INSERT INTO daily_reviews (user_id, review_date, content, version) VALUES (?, ?, ?, 1)',
          [...key, content],
        );
        changed = true;
      } catch (error) {
        if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ER_DUP_ENTRY')) throw error;
        changed = false;
      }
    } else {
      // Even explicit clears keep the row and advance its version. A cleared
      // day must never look like a day that has not yet been created.
      const [result] = await db.query<ResultSetHeader>(
        `UPDATE daily_reviews SET content = ?, version = version + 1
         WHERE user_id = ? AND review_date = ? AND version = ?`,
        [content, ...key, version],
      );
      changed = result.affectedRows === 1;
    }

    if (changed) {
      await invalidateReviewDates(db, user.id, [date]);
    } else {
      // A lost acknowledgement can cause a retry with the same old version.
      // Compare the exact text, independent of the SQL collation, and never
      // acknowledge the same text at a later revision (A → B → A).
      const [rows] = await db.query<RowDataPacket[]>(
        'SELECT version, content FROM daily_reviews WHERE user_id = ? AND review_date = ?', key,
      );
      if (rows[0]?.version !== version + 1 || rows[0].content !== content) {
        throw serviceError(409, '日记已在其他设备更新，请对比最新内容后再保存。');
      }
    }
    return { ok: true, version: version + 1 };
  });
}
