import {
  type AuthenticatedUser,
  type VersionedDurationChartPrefs,
  durationChartPrefsQuerySchema,
  versionedDurationChartPrefsSchema,
} from '@plainlist/shared';
import type { ResultSetHeader, RowDataPacket } from 'mysql2';
import { pool } from '../../db/pool';

function revisionConflict() {
  return Object.assign(new Error('duration chart preferences changed'), { status: 409 });
}

function decode(value: unknown): unknown {
  return typeof value === 'string' ? JSON.parse(value) : value;
}

export async function getDurationChartPrefs(
  user: AuthenticatedUser,
  query: unknown,
): Promise<VersionedDurationChartPrefs> {
  const parsed = durationChartPrefsQuerySchema.parse(query);
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT hidden_plan_ids, merges, version
     FROM duration_chart_prefs
     WHERE user_id = ? AND scope = ? AND scope_key = ?
     LIMIT 1`,
    [user.id, parsed.scope, parsed.scopeKey],
  );

  const row = rows[0];
  if (!row) return { hiddenPlanIds: [], merges: [], version: 0 };
  const prefs = versionedDurationChartPrefsSchema.safeParse({
    hiddenPlanIds: decode(row.hidden_plan_ids),
    merges: decode(row.merges),
    version: row.version,
  });
  if (!prefs.success) throw new Error('invalid stored chart preferences');
  return prefs.data;
}

export async function upsertDurationChartPrefs(
  user: AuthenticatedUser,
  query: unknown,
  payload: unknown,
): Promise<VersionedDurationChartPrefs> {
  const parsed = durationChartPrefsQuerySchema.parse(query);
  const body = versionedDurationChartPrefsSchema.parse(payload);
  const key = [user.id, parsed.scope, parsed.scopeKey];
  const fields = [JSON.stringify(body.hiddenPlanIds), JSON.stringify(body.merges)];

  if (body.version === 0) {
    // The unique scope key decides racing first writes. Never overwrite the winner.
    try {
      await pool.query(
        `INSERT INTO duration_chart_prefs (user_id, scope, scope_key, hidden_plan_ids, merges, version)
         VALUES (?, ?, ?, CAST(? AS JSON), CAST(? AS JSON), 1)`,
        [...key, ...fields],
      );
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ER_DUP_ENTRY') {
        throw revisionConflict();
      }
      throw error;
    }
  } else {
    const [result] = await pool.query<ResultSetHeader>(
      `UPDATE duration_chart_prefs
       SET hidden_plan_ids = CAST(? AS JSON), merges = CAST(? AS JSON), version = version + 1
       WHERE user_id = ? AND scope = ? AND scope_key = ? AND version = ?`,
      [...fields, ...key, body.version],
    );
    if (result.affectedRows !== 1) throw revisionConflict();
  }

  return { ...body, version: body.version + 1 };
}
