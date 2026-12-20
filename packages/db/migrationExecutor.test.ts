import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { splitMigration, renderSchema } from './migrationExecutor';

describe('schema recovery', () => {
  it('keeps the empty-database bootstrap and migration ledger in sync', async () => {
    const snapshot = await renderSchema();
    expect(snapshot).toContain('CREATE TABLE IF NOT EXISTS plugins');
    expect(snapshot).toContain('CREATE TABLE IF NOT EXISTS activity_mcp_oauth_grants');
    expect(snapshot).toContain('CREATE TABLE IF NOT EXISTS activity_goal_snapshots');
    expect(snapshot).toContain('ALTER TABLE daily_reviews ADD COLUMN version INT UNSIGNED NOT NULL DEFAULT 1');
    expect(readFileSync(join(__dirname, 'schema.sql'), 'utf8')).toEqual(snapshot);
  });

  it('only accepts the supported single-statement migration format', () => {
    expect(splitMigration('-- release\r\nUPDATE plans SET x = 1;\r\nUPDATE plans SET y = 2;')).toEqual([
      'UPDATE plans SET x = 1', 'UPDATE plans SET y = 2',
    ]);
    for (const sql of ['ALTER TABLE x DROP COLUMN y;', 'UPDATE a SET x = 1; DELETE FROM a;', 'BEGIN;', '']) {
      expect(() => splitMigration(sql)).toThrow();
    }
  });
});
