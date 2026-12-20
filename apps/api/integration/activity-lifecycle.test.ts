import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import mysql, { type Connection, type Pool, type RowDataPacket } from 'mysql2/promise';
import { normalizeWeekStart } from '@plainlist/shared';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { digestBatches } from '../../web/src/features/chatgpt-activity/syncChatgptActivity';
import { appendActivityDigest, deleteActivitySource } from '../src/modules/activity-knowledge/service';
import { generateDailyDigest } from '../src/modules/activity-knowledge/daily';
import { generateWeeklyIntelligence } from '../src/modules/activity-knowledge/weekly';
import { excludeSourceDay } from '../src/modules/chatgpt-activity/sources';
import { reconcileChatgptActivity, reportChatgptActivityProgress } from '../src/modules/chatgpt-activity/service';
import { analyzeUserProfile, listTraitEvidence, listUserProfile, updateUserProfileTrait } from '../src/modules/user-profile/service';
import { generateAiIntake } from '../src/modules/ai-intake/service';

const { parseArchive, buildLocalDigest } = createRequire(__filename)('../../web/electron/chatgpt-local-sync.cjs');
const socketPath = process.env.PLAINLIST_TEST_MYSQL_SOCKET;
const url = process.env.PLAINLIST_TEST_MYSQL_URL;
let pool: Pool;
vi.mock('../src/config/env', () => ({ env: { APP_TIME_ZONE: 'Asia/Shanghai' } }));
vi.mock('../src/db/pool', () => ({
  pool: {
    getConnection: () => pool.getConnection(),
    query: (sql: string, args: unknown[]) => pool.query(sql, args),
  },
}));
const complete = vi.hoisted(() => vi.fn());
vi.mock('../src/modules/ai-intake/settings', () => ({
  resolveAiConfigForUser: async () => ({}), resolveIntakeAiConfigForUser: async () => ({}),
  assertAiConfigured: () => ({}), resolveIntakeTimeout: () => 1_000,
}));
vi.mock('../src/modules/ai-shared/llm', () => ({
  chatComplete: complete, aiProviderConfigured: () => true,
  extractJsonObject: (s: string) => s, stripModelArtifacts: (s: string) => s, repairTruncatedJson: (s: string) => s,
}));

function source(count: number) {
  const days = Array.from({ length: count }, (_, i) => '2026-09-' + String(i + 1).padStart(2, '0'));
  const archive = parseArchive({
    conversation_id: 'one-conversation',
    messages: days.map(day => ({ message_id: day, role: 'user', occurred_at: day + 'T09:00:00Z',
      content: '完成了 XYZ 项目的代码回归测试。' })),
  });
  return { days, batches: digestBatches({ hash: archive.canonicalHash, digest: buildLocalDigest(archive) }) };
}
function account(id: number) {
  return { id, username: 'fixture' + id, isAdmin: false };
}
const sync = { affectedDates: [], checked: 1, changed: 1, skipped: 0, finalizeThrough: '2026-09-30' };
const intake = { model: 'fixture', text: JSON.stringify({ items: [{ name: '散步', time: '09:00', type: 'todo' }] }) };

// No application pool, network model, user data or pre-existing schema.
describe.skipIf(!socketPath || !url)('activity lifecycle on isolated MySQL', () => {
  const database = 'plainlist_test_activity_' + randomUUID().replaceAll('-', '');
  let db: Connection;
  let created = false;
  beforeAll(async () => {
    const target = new URL(url!);
    if (target.protocol !== 'mysql:' || !['127.0.0.1', 'localhost'].includes(target.hostname)
        || !/^\/plainlist_test(?:_[a-z0-9_]+)?$/.test(target.pathname)) {
      throw new Error('The integration test requires a loopback MySQL plainlist_test database');
    }
    const config = {
      socketPath, user: decodeURIComponent(target.username), password: decodeURIComponent(target.password),
      dateStrings: true, charset: 'utf8mb4',
    };
    db = await mysql.createConnection({ ...config, multipleStatements: true });
    await db.query('CREATE DATABASE ?? DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci', [database]);
    created = true;
    await db.query('USE ??', [database]);
    await db.query(await readFile(join(__dirname, '../../../packages/db/schema.sql'), 'utf8'));
    await db.query('INSERT INTO users (id, username, password) VALUES ?',
      [[1, 2, 3, 4, 9, 30].map(id => [id, account(id).username, 'unused'])]);
    pool = mysql.createPool({ ...config, database, connectionLimit: 4 });
  }, 30_000);
  afterAll(async () => {
    try { await pool?.end(); } finally {
      try { if (created) await db.query('DROP DATABASE ??', [database]); }
      finally { await db?.end(); }
    }
  }, 30_000);

  it.each([4, 9, 30])('persists one source and the same %i dates across indexes, journals and weekly evidence', async length => {
    const user = account(length);
    const { days, batches } = source(length);
    complete.mockResolvedValue({ text: '{"summary":"fixture","mainProgress":"fixture"}', provider: 'fixture', model: 'fixture' });
    if (batches.length > 1) {
      await expect(appendActivityDigest(user, batches.at(-1))).rejects.toMatchObject({ status: 409 });
      await expect(appendActivityDigest(user, batches[0])).resolves.toMatchObject({ pending: true });
      expect((await db.query('SELECT id FROM activity_sources WHERE user_id = ?', [user.id]))[0]).toEqual([]);
    }
    for (const batch of batches) await appendActivityDigest(user, batch);
    // A lost response to the final part permits retry without duplicates.
    await expect(appendActivityDigest(user, batches.at(-1))).resolves.toMatchObject({ factCount: 0, affectedDates: days });
    for (const table of ['activity_source_dates', 'activity_facts']) {
      const [rows] = await db.query<RowDataPacket[]>('SELECT source_id, date_key FROM ?? WHERE user_id = ? ORDER BY date_key', [table, user.id]);
      expect(rows.map(row => row.date_key)).toEqual(days);
      expect(new Set(rows.map(row => row.source_id)).size).toBe(1);
    }
    const { journals } = await reconcileChatgptActivity(user, { ...sync, presentationOnly: true });
    expect(journals.map(journal => journal.date)).toEqual(days);
    for (const day of days) {
      const result = await generateDailyDigest(user, day);
      expect(result.content?.outputs).toEqual(['完成了 XYZ 项目的代码回归测试。']);
    }
    for (const week of new Set(days.map(normalizeWeekStart))) {
      expect((await generateWeeklyIntelligence(user, week)).status).toBe('ready');
    }
    const [rows] = await db.query<RowDataPacket[]>('SELECT evidence_daily_dates FROM weekly_activity_intelligence WHERE user_id = ? ORDER BY week_start', [user.id]);
    expect(rows.flatMap(row => row.evidence_daily_dates)).toEqual(days);
  }, 30_000);

  it.each(['exclude', 'delete'])('withdraws profile text and in-flight responses on %s, including failed reanalysis', async kind => {
    const user = account(kind === 'exclude' ? 1 : 2);
    const { days, batches } = source(1);
    const { sourceId } = await appendActivityDigest(user, batches[0]);
    await analyzeUserProfile(user, {});
    const initial = await listUserProfile(user);
    const trait = initial.traits[0];
    expect(trait.generatedSummary).toContain('XYZ');
    await updateUserProfileTrait(user, { id: trait.id }, { title: '手动保留', impactRatio: 0.5 });
    const run = () => generateAiIntake(user, { text: '九点散步' });
    let release!: (value: typeof intake) => void;
    const blocked = new Promise<typeof intake>(resolve => { release = resolve; });
    complete.mockClear().mockReturnValueOnce(blocked).mockResolvedValue(intake);
    const pending = run();
    await vi.waitFor(() => expect(complete).toHaveBeenCalledOnce(), { timeout: 5_000 });
    expect(JSON.stringify(complete.mock.calls[0])).toContain('XYZ');
    if (kind === 'exclude') await excludeSourceDay(user, { id: sourceId, date: days[0] });
    else await deleteActivitySource(user, { id: sourceId });
    release(intake);
    await expect(pending).rejects.toMatchObject({ status: 409 });
    await db.query("CREATE TRIGGER fail_analysis BEFORE INSERT ON user_profile_runs FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='fixture'");
    try { await expect(analyzeUserProfile(user, {})).rejects.toThrow(); }
    finally { await db.query('DROP TRIGGER fail_analysis'); }
    const verify = async () => {
      complete.mockClear();
      await run();
      expect(JSON.stringify(complete.mock.calls)).not.toContain('XYZ');
      const profile = await listUserProfile(user);
      expect(JSON.stringify(profile)).not.toContain('XYZ');
      expect(profile.traits[0]).toMatchObject({ title: '手动保留', impactRatio: 0.5, generatedSummary: '', supportCount: 0 });
      expect(await listTraitEvidence(user, { id: trait.id })).toEqual([]);
    };
    await verify();
    await expect(analyzeUserProfile(user, {})).resolves.toMatchObject({ evidenceCount: 0, traitCount: 0 });
    await verify();
  }, 15_000);

  it('holds pause and disconnect across late reconcile, older reports, legacy clients and reconnect', async () => {
    const user = account(3);
    const report = (data: unknown) => reportChatgptActivityProgress(user, data);
    await report({ syncState: 'enabled', generation: 1 });
    await appendActivityDigest(user, source(1).batches[0]);
    let release!: () => void;
    complete.mockClear().mockReturnValueOnce(new Promise(resolve => {
      release = () => resolve({ text: '今天完成了代码项目的所有回归测试。' });
    }));
    const pending = reconcileChatgptActivity(user, sync);
    await vi.waitFor(() => expect(complete).toHaveBeenCalledOnce(), { timeout: 5_000 });
    await report({ syncState: 'paused', generation: 2 });
    release();
    await pending;
    const done = { checked: 2, changed: 2, skipped: 0, syncState: 'complete' };
    for (const late of [done, { ...done, generation: 1, sequence: 3 }, { generation: 1, syncState: 'enabled' }]) {
      await expect(report(late)).resolves.toMatchObject({ syncState: 'paused', viaDesktop: false });
    }
    await report({ syncState: 'disabled', generation: 3 });
    await expect(report({ generation: 2, syncState: 'paused' })).resolves.toMatchObject({ syncState: 'disabled' });
    await report({ syncState: 'enabled', generation: 4 });
    await Promise.all([2, 1].map(sequence => report({ ...done, generation: 4, sequence, processed: sequence })));
    await expect(report({ ...done, generation: 4, sequence: 1, processed: 1 })).resolves.toMatchObject({ processed: 2, status: 'connected' });
    await expect(report({ ...done, syncState: 'partial', generation: 4, sequence: 3, skipped: 1, issues: ['missing_conversation_id'] }))
      .resolves.toMatchObject({ syncState: 'partial', issues: ['missing_conversation_id'], skipped: 1 });
  }, 15_000);
});
