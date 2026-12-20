import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import mysql, { type Connection, type RowDataPacket } from 'mysql2/promise';
import { migrateSchema } from '../migrationExecutor';
import { discoverMigrationFilenames } from '../migrationDiscovery';

const socketPath = process.env.PLAINLIST_TEST_MYSQL_SOCKET;
const url = process.env.PLAINLIST_TEST_MYSQL_URL;
async function rows(db: Connection, sql: string) {
  return (await db.query<RowDataPacket[]>(sql))[0];
}
async function schema(db: Connection) {
  const result: Record<string, string> = {};
  for (const row of await rows(db, 'SHOW TABLES')) {
    const table = String(Object.values(row)[0]);
    const ddl = (await rows(db, 'SHOW CREATE TABLE ' + mysql.escapeId(table)))[0]['Create Table'];
    result[table] = ddl.replace(/ AUTO_INCREMENT=\d+/, '');
  }
  return result;
}

// Only use a disposable local fixture. Do not read .env or use the application pool.
test('bootstrap, interrupted DDL and DML, upgrade, rerun and snapshot have identical schema', {
  skip: !socketPath || !url,
}, async () => {
  const target = new URL(url!);
  assert.equal(target.protocol, 'mysql:');
  assert.match(target.hostname, /^(localhost|127\.0\.0\.1)$/);
  assert.match(target.pathname, /^\/plainlist_test(?:_[a-z0-9_]+)?$/);
  const db = await mysql.createConnection({
    socketPath, user: decodeURIComponent(target.username), password: decodeURIComponent(target.password),
    multipleStatements: true, dateStrings: true,
  });
  const owned: string[] = [];
  async function empty() {
    const name = 'plainlist_test_' + randomUUID().replaceAll('-', '');
    await db.query('CREATE DATABASE ?? DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci', [name]);
    owned.push(name);
    await db.query('USE ??', [name]);
  }
  try {
    const files = discoverMigrationFilenames(await readdir(join(__dirname, '../migrations')));
    await empty();
    await db.query(await readFile(join(__dirname, '../schema.sql'), 'utf8'));
    const expected = await schema(db);
    await migrateSchema(db);
    assert.deepEqual(await schema(db), expected);
    await empty();
    await migrateSchema(db);
    assert.deepEqual(await schema(db), expected);

    await empty();
    await migrateSchema(db, files.slice(0, 1));
    await db.query("INSERT INTO users (username,password) VALUES ('fixture','unused')");
    await db.query("INSERT INTO plans (user_id,type,name) VALUES (1,'todo','old task')");
    // Simulate an old runner having already committed both DDL statements.
    await db.query('ALTER TABLE plans ADD COLUMN scheduled_date DATE NULL AFTER time');
    await db.query('CREATE INDEX idx_plans_user_scheduled ON plans (user_id, scheduled_date)');
    await migrateSchema(db, files.filter(f => f < '014'));
    assert.ok((await rows(db, 'SELECT scheduled_date FROM plans'))[0].scheduled_date);
    await db.query('ALTER TABLE plans ADD COLUMN stopped_from INT NULL');
    await assert.rejects(migrateSchema(db), /Conflicting column/);
    await db.query('ALTER TABLE plans MODIFY stopped_from DATE NULL');
    await migrateSchema(db, files.filter(f => f < '015'));
    // A DDL implicit commit survives a failed ledger write.
    await db.query("CREATE TRIGGER interrupt_ddl BEFORE INSERT ON schema_migrations FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='ddl receipt lost'");
    await assert.rejects(migrateSchema(db), /ddl receipt lost/);
    await db.query('DROP TRIGGER interrupt_ddl');
    assert.equal((await rows(db, "SHOW COLUMNS FROM duration_chart_prefs LIKE 'version'"))[0].Default, '1');
    await assert.rejects(migrateSchema(db, files.filter(f => f < '015')), /Unresolved/);
    await db.query(`INSERT INTO activity_sources
      (user_id, source_type, idempotency_key, date_start, date_end, schema_version, content_hash, compact_payload)
      VALUES (1, 'chatgpt-local-sync', 'legacy', '2026-09-01', '2026-09-05', '1', 'a',
      JSON_OBJECT('dailySemanticFacts', JSON_ARRAY(
        JSON_OBJECT('dateKey','2026-09-01'), JSON_OBJECT('dateKey','2026-09-05'),
        JSON_OBJECT('dateKey','2026-09-05'), JSON_OBJECT('dateKey','2026-02-31'))))`);
    await migrateSchema(db, files.filter(f => f < '018'));
    const dates = await rows(db, 'SELECT date_key FROM activity_source_dates ORDER BY date_key');
    assert.deepEqual(dates.map(d => d.date_key), ['2026-09-01', '2026-09-05']);
    await db.query(`INSERT INTO activity_goals
      (user_id,title,priority_rank,time_horizon,success_signals,anti_goals,version)
      VALUES (1,'initial',1,'near_term',JSON_ARRAY(),JSON_ARRAY(),3)`);
    // Existing and explicitly cleared days are both present in upgraded databases.
    await db.query(`INSERT INTO daily_reviews (user_id, review_date, content) VALUES
      (1, '2026-08-29', '未更改的原文'), (1, '2026-08-30', '')`);
    // Crash the final receipt after the snapshot INSERT, inside its transaction.
    await db.query("CREATE TRIGGER fail_receipt BEFORE INSERT ON schema_migrations FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='interrupted'");
    await assert.rejects(migrateSchema(db), /interrupted/);
    assert.equal((await rows(db, 'SELECT * FROM activity_goal_snapshots')).length, 0);
    assert.equal((await rows(db, 'SELECT next_step FROM schema_migration_progress'))[0].next_step, 2);
    await db.query('DROP TRIGGER fail_receipt');
    await migrateSchema(db);
    await migrateSchema(db);
    const diaries = await rows(db, 'SELECT content, version FROM daily_reviews ORDER BY review_date');
    assert.deepEqual(diaries.map(row => [row.content, row.version]), [['未更改的原文', 1], ['', 1]]);
    const goals = await rows(db, 'SELECT * FROM activity_goal_snapshots');
    assert.equal(goals.length, 1);
    assert.equal(goals[0].version, 3);
    assert.equal(goals[0].title, 'initial');
    assert.equal((await rows(db, 'SELECT * FROM schema_migration_progress')).length, 0);
    assert.deepEqual((await rows(db, 'SELECT filename FROM schema_migrations ORDER BY filename')).map(r => r.filename), files);
    assert.deepEqual(await schema(db), expected);
    await db.query("UPDATE schema_migrations SET checksum = 'changed' WHERE filename = ?", [files[0]]);
    await assert.rejects(migrateSchema(db), /Checksum mismatch/);
    console.log('Compared ' + Object.keys(expected).length + ' tables and ' + files.length + ' migrations');
  } finally {
    try {
      for (const name of owned) await db.query('DROP DATABASE ??', [name]);
    } finally {
      await db.end();
    }
  }
});
