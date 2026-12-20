import mysql, { type Connection } from 'mysql2/promise';
import { expect, it, vi } from 'vitest';
import { generateDailyDigest } from '../src/modules/activity-knowledge/daily';
import { listReviewIndex } from '../src/modules/reviews/service';
import { WEEK_GOALS_SQL } from '../src/modules/activity-goals/snapshots';
import { generateWeeklyIntelligence } from '../src/modules/activity-knowledge/weekly';

import { randomUUID } from 'node:crypto';

// MySQL cannot reopen a temporary table twice in a grouped self-join.
// Use a test-owned schema for the real snapshot query. Never use the
// application pool, its environment configuration, or a live model provider.
const url = process.env.PLAINLIST_TEST_MYSQL_URL;
let connection: Connection;
const complete = vi.fn();
vi.mock('../src/db/pool', () => ({
  pool: {
    query: (sql: string, values: unknown[]) => connection.query(sql, values),
    getConnection: async () => ({
      query: connection.query.bind(connection),
      beginTransaction: () => connection.beginTransaction(),
      commit: () => connection.commit(),
      rollback: () => connection.rollback(),
      release() {},
    }),
  },
}));
vi.mock('../src/modules/ai-intake/settings', () => ({ resolveAiConfigForUser: async () => ({ provider: 'fixture' }) }));
vi.mock('../src/modules/ai-shared/llm', () => ({
  chatComplete: () => complete(), extractJsonObject: (text: string) => text,
}));

it.skipIf(!url)('uses real MySQL JSON columns for initial writes, cache hits and damaged content', async () => {
  const target = new URL(url!);
  if (target.protocol !== 'mysql:' || !['127.0.0.1', 'localhost'].includes(target.hostname)
      || !/^\/plainlist_test(?:_[a-z0-9_]+)?$/.test(target.pathname)) {
    throw new Error('The integration test requires a loopback MySQL plainlist_test database');
  }
  connection = await mysql.createConnection({
    host: '127.0.0.1', port: Number(target.port || 3306), database: target.pathname.slice(1),
    socketPath: process.env.PLAINLIST_TEST_MYSQL_SOCKET || undefined,
    user: decodeURIComponent(target.username), password: decodeURIComponent(target.password), dateStrings: ['DATE'],
  });
  const database = 'plainlist_test_activity_' + randomUUID().replaceAll('-', '');
  let owned = false;
  try {
    await connection.query('CREATE DATABASE ?? CHARACTER SET utf8mb4', [database]);
    owned = true;
    await connection.query('USE ??', [database]);
    const common = `id INT AUTO_INCREMENT PRIMARY KEY, user_id INT, status VARCHAR(24), input_hash CHAR(64),
      prompt_version VARCHAR(40), schema_version VARCHAR(40), content JSON, evidence_fact_ids JSON,
      provider VARCHAR(64), model VARCHAR(64), generated_at TIMESTAMP NULL, error_code VARCHAR(80)`;
    await connection.query(`CREATE TEMPORARY TABLE daily_activity_digests
      (${common}, date_key DATE, UNIQUE(user_id, date_key)) ENGINE=InnoDB`);
    await connection.query(`CREATE TEMPORARY TABLE weekly_activity_intelligence
      (${common}, week_start DATE, source_date_from DATE, source_date_to DATE, evidence_daily_dates JSON,
       UNIQUE(user_id, week_start)) ENGINE=InnoDB`);
    await connection.query(`CREATE TEMPORARY TABLE activity_facts (id INT, user_id INT, date_key DATE,
      fact_hash CHAR(64), category VARCHAR(32), summary VARCHAR(100), output_state VARCHAR(32), exploration_state VARCHAR(32))`);
    await connection.query(`CREATE TABLE activity_goal_snapshots (goal_id INT, user_id INT, effective_week DATE, version INT,
      title TEXT, description TEXT, priority_rank INT,
      time_horizon TEXT, domain TEXT, success_signals JSON, anti_goals JSON, status VARCHAR(32))`);
    await connection.query('CREATE TEMPORARY TABLE users (id INT PRIMARY KEY)');
    await connection.query('INSERT INTO users VALUES (5)');
    await connection.query(`INSERT INTO activity_facts VALUES
      (1, 5, '2026-09-04', 'test', 'output', 'test release', 'produced', 'unknown')`);
    const user = { id: 5, username: 'fixture', isAdmin: false };
    const day = () => generateDailyDigest(user, '2026-09-04');
    await connection.query(`CREATE TEMPORARY TABLE daily_reviews
      (user_id INT, review_date DATE, content TEXT, version INT UNSIGNED NOT NULL DEFAULT 1, UNIQUE KEY (user_id,review_date)) CHARSET=utf8mb4`);
    await connection.query(`INSERT INTO daily_reviews (user_id, review_date, content) VALUES
      (5, '2026-08-28', '   '), (5,'2026-08-29','other'), (6,'2026-08-30','private'),
      (5, '2026-08-31', CONCAT(REPEAT('记', 85), 'Target')), (5,'2026-09-01','later')`);
    await expect(listReviewIndex(user, { from: '2026-08-01', to: '2026-08-31', query: 'target' }))
      .resolves.toEqual([
        { dateKey: '2026-08-29', preview: 'other', version: 1, matches: false },
        { dateKey: '2026-08-31', preview: '记'.repeat(80), version: 1, matches: true },
      ]);
    const week = () => generateWeeklyIntelligence(user, '2026-08-31');
    complete.mockResolvedValue({ text: '{"mainProgress":"fixture","summary":"fixture"}', provider: 'fixture', model: 'fixture' });
    for (const generate of [day, week]) {
      await expect(generate()).resolves.toMatchObject({ status: 'ready', cached: false });
      await expect(generate()).resolves.toMatchObject({ status: 'ready', cached: true });
    }
    expect(complete).toHaveBeenCalledTimes(2);
    const [rows] = await connection.query('SELECT content FROM daily_activity_digests');
    expect((rows as Array<{ content: unknown }>)[0].content).toMatchObject({ mainProgress: 'fixture' });
    await connection.query("UPDATE weekly_activity_intelligence SET content = JSON_OBJECT('summary', 42)");
    await expect(week()).resolves.toMatchObject({ status: 'ready', cached: false });
    await connection.query("UPDATE daily_activity_digests SET content = JSON_OBJECT('outputs', 1)");
    await expect(day()).resolves.toMatchObject({ status: 'ready', cached: false });
    await expect(week()).resolves.toMatchObject({ status: 'ready', cached: false });
    expect(complete).toHaveBeenCalledTimes(5);

    // Adding or archiving a goal later must not reinterpret an older week.
    await connection.query(`INSERT INTO activity_goal_snapshots
      (user_id, goal_id, effective_week, version, title, status, success_signals, anti_goals) VALUES
      (5,1,'2026-09-07',1,'first','active',JSON_ARRAY(),JSON_ARRAY()),
      (5,1,'2026-09-14',2,'later','archived',JSON_ARRAY(),JSON_ARRAY()),
      (6,2,'2026-08-31',1,'private','active',JSON_ARRAY(),JSON_ARRAY())`);
    await expect(week()).resolves.toMatchObject({ status: 'ready', cached: true });
    const [prior] = await connection.query(WEEK_GOALS_SQL, [5, '2026-09-07']);
    const [current] = await connection.query(WEEK_GOALS_SQL, [5, '2026-09-14']);
    expect(prior).toMatchObject([{ title: 'first', version: 1 }]);
    expect(current).toEqual([]);
    complete.mockImplementationOnce(async () => {
      await connection.query(`UPDATE activity_goal_snapshots SET version = 3, title = 'changed'
        WHERE user_id = 5 AND goal_id = 1 AND effective_week = '2026-09-07'`);
      return { text: '{"summary":"stale"}', provider: 'fixture', model: 'fixture' };
    });
    await expect(generateWeeklyIntelligence(user, '2026-09-07')).resolves.toMatchObject({ status: 'dirty', cached: false });
  } finally {
    try {
      if (owned) await connection.query('DROP DATABASE ??', [database]);
    } finally { await connection.end(); }
  }
}, 15000);
