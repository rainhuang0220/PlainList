import type { PoolConnection } from 'mysql2/promise';
import { createReviewClock, normalizeWeekStart } from '@plainlist/shared';
import { env } from '../../config/env';
import type { ActivityGoalRecord } from './service';

const clock = createReviewClock({ timezone: env.APP_TIME_ZONE });

// Serialize the short publish transaction with goal edits. Inference and
// other external calls are always made before taking this lock.
export async function lockGoalOwner(db: PoolConnection, owner: number) {
  await db.query('SELECT id FROM users WHERE id = ? FOR UPDATE', [owner]);
}

export async function saveGoalSnapshot(db: PoolConnection, owner: number, goal: ActivityGoalRecord) {
  const week = normalizeWeekStart(clock.currentDateKey());
  await db.query(
    `INSERT INTO activity_goal_snapshots
       (user_id, goal_id, effective_week, version, title, description, priority_rank, time_horizon, status, domain, success_signals, anti_goals)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE version = VALUES(version), title = VALUES(title), description = VALUES(description),
       priority_rank = VALUES(priority_rank), time_horizon = VALUES(time_horizon), status = VALUES(status),
       domain = VALUES(domain), success_signals = VALUES(success_signals), anti_goals = VALUES(anti_goals)`,
    [owner, goal.id, week, goal.version, goal.title, goal.description, goal.priorityRank, goal.timeHorizon, goal.status,
      goal.domain, JSON.stringify(goal.successSignals), JSON.stringify(goal.antiGoals)],
  );
  await db.query(
    `UPDATE weekly_activity_intelligence SET status = 'dirty', content = NULL, error_code = NULL
     WHERE user_id = ? AND week_start >= ?`, [owner, week],
  );
}

// Select the last revision first. Filtering 'active' inside the window
// would resurrect a goal once the user pauses or archives it.
export const WEEK_GOALS_SQL = `
  SELECT goal_id AS id, title, description, priority_rank, time_horizon, domain, success_signals, anti_goals, version
    FROM (
      SELECT s.*, ROW_NUMBER() OVER (PARTITION BY goal_id ORDER BY effective_week DESC) AS recency
      FROM activity_goal_snapshots s
      WHERE user_id = ? AND effective_week <= ?
    ) week_goals
    WHERE recency = 1 AND status = 'active'
    ORDER BY priority_rank ASC, id ASC`;
