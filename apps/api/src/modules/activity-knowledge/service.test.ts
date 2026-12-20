import { beforeEach, describe, expect, it, vi } from 'vitest';
import { canonicalHash } from '@plainlist/shared';

const query = vi.fn();
const tx = { query, beginTransaction: vi.fn(), commit: vi.fn(), rollback: vi.fn(), release: vi.fn() };
vi.mock('../../db/pool', () => ({ pool: { getConnection: async () => tx, query: (...args: unknown[]) => query(...args) } }));
beforeEach(() => vi.clearAllMocks());

import { appendActivityDigest, deleteActivitySource } from './service';

const user = { id: 7, username: 'reader', isAdmin: false };
const digest = {
  sourceExternalId: 'chat-123', idempotencyKey: 'digest-123', dateKey: '2026-08-30',
  summary: '完成 remote MCP 方案并确认安全边界。', activities: ['研究官方 MCP'], outputs: ['完成 ADR'], learnings: ['普通历史不可读取'], decisions: ['显式保存'], unresolved: [],
  candidateGoalRelations: [],
};

describe('activity digest ingestion', () => {
  beforeEach(() => query.mockReset());

  it('is idempotent for an unchanged explicit digest and does not duplicate facts', async () => {
    query.mockResolvedValueOnce([[{ id: 44, schema_version: 'v2', status: 'active', content_hash: canonicalHash(digest) }]]);

    await expect(appendActivityDigest(user, digest)).resolves.toEqual({ sourceId: 44, factCount: 0, created: false, affectedDates: [] });
    expect(query).toHaveBeenCalledTimes(1);
    expect(String(query.mock.calls[0]?.[0])).toMatch(/idempotency_key/i);
    expect(query.mock.calls[0]?.[1]).toContain(7);
  });

  it('invalidates the union of old and new source fact dates on update', async () => {
    query.mockResolvedValueOnce([[{ id: 44, content_hash: 'old-hash' }]])
      .mockResolvedValueOnce([[{ date_key: '2026-08-29' }, { date_key: '2026-08-30' }]])
      .mockResolvedValueOnce([{ affectedRows: 1 }]).mockResolvedValueOnce([{ affectedRows: 2 }])
      .mockResolvedValue([{ affectedRows: 1 }]);
    const changed = { ...digest, sourceType: 'chatgpt-local-sync' as const, summary: '更新后的摘要', dateKey: '2026-08-31' };
    await appendActivityDigest(user, changed);
    const daily = query.mock.calls.find(([sql]) => /UPDATE daily_activity_digests/i.test(String(sql)));
    expect(daily?.[1]).toEqual([7, '2026-08-29', '2026-08-30', '2026-08-31']);
    const weekly = query.mock.calls.find(([sql]) => /UPDATE weekly_activity_intelligence/i.test(String(sql)));
    expect(weekly?.[1]).toEqual([7, '2026-08-24', '2026-08-31']);
    const journals = query.mock.calls.find(([sql]) => /UPDATE chatgpt_daily_journals/i.test(String(sql)));
    expect(journals?.[1]).toEqual([7, '2026-08-29', '2026-08-30', '2026-08-31']);
  });

  it('replaces one stable local conversation source while preserving fact dates across days', async () => {
    query.mockResolvedValueOnce([]).mockResolvedValueOnce([{ insertId: 88 }]).mockResolvedValue({ affectedRows: 1 });
    await appendActivityDigest(user, {
      ...digest,
      sourceType: 'chatgpt-local-sync',
      sourceExternalId: 'conversation-stable-id',
      idempotencyKey: 'local-conversation-stable-id',
      occurredAt: '2026-08-31T10:00:00.000Z',
      localFacts: [
        { dateKey: '2026-08-30', category: 'engineering', title: '开展软件工程工作', completed: false },
        { dateKey: '2026-08-31', category: 'engineering', title: '排查并修复软件工程问题', completed: true },
      ],
    });
    const sourceInsert = query.mock.calls.find(([sql]) => /INSERT INTO activity_sources/i.test(String(sql)));
    expect(sourceInsert?.[1]).toContain('chatgpt-local-sync');
    expect(sourceInsert?.[1]?.[6]).toBe('2026-08-31 10:00:00.000');
    const factDates = query.mock.calls.filter(([sql]) => /INSERT INTO activity_facts/i.test(String(sql))).map(([, values]) => values?.[2]);
    expect(factDates).toEqual(['2026-08-30', '2026-08-31']);
  });

  it('tombstones a source and dirties only its fact dates and weeks', async () => {
    query.mockResolvedValueOnce([[{ date_key: '2026-08-30' }, { date_key: '2026-08-31' }]])
      .mockResolvedValueOnce([{ affectedRows: 1 }]).mockResolvedValueOnce([{ affectedRows: 2 }])
      .mockResolvedValueOnce([{ affectedRows: 1 }]).mockResolvedValueOnce([{ affectedRows: 1 }]);

    await expect(deleteActivitySource(user, { id: 44 })).resolves.toBeUndefined();
    expect(String(query.mock.calls[1]?.[0])).toMatch(/WHERE id = \? AND user_id = \?/i);
    expect(query.mock.calls[1]?.[1]).toEqual([44, 7]);
    expect(query.mock.calls.some(([sql]) => /DELETE FROM activity_facts/i.test(String(sql)))).toBe(true);
    expect(query.mock.calls.some(([sql]) => /daily_activity_digests/i.test(String(sql)))).toBe(true);
    expect(query.mock.calls.some(([sql]) => /weekly_activity_intelligence/i.test(String(sql)))).toBe(true);
    expect(query.mock.calls.every(([sql]) => !/WHERE user_id = \?\s*$/i.test(String(sql)) || !/daily_activity_digests|weekly_activity_intelligence/i.test(String(sql)))).toBe(true);
  });

  it('lets an admin ingest their own chatgpt digest into their user_id only', async () => {
    const admin = { id: 2, username: 'owner', isAdmin: true };
    query.mockResolvedValueOnce([]).mockResolvedValueOnce([{ insertId: 91 }]).mockResolvedValue({ affectedRows: 1 });
    await appendActivityDigest(admin, {
      ...digest,
      sourceType: 'chatgpt-local-sync',
      sourceExternalId: 'conversation-admin-self',
      idempotencyKey: 'local-conversation-admin-self',
      localFacts: [{ dateKey: '2026-08-31', category: 'engineering', title: '推进工程工作', completed: false }],
    });
    const sourceInsert = query.mock.calls.find(([sql]) => /INSERT INTO activity_sources/i.test(String(sql)));
    expect(sourceInsert?.[1]?.[0]).toBe(2);
    const factInsert = query.mock.calls.find(([sql]) => /INSERT INTO activity_facts/i.test(String(sql)));
    expect(factInsert?.[1]?.[0]).toBe(2);
    expect(JSON.stringify(query.mock.calls)).not.toMatch(/"user_id":99|"userId":99/);
  });

  it('stores daily semantic facts in compact payload without using them as Activity titles', async () => {
    query.mockResolvedValueOnce([]).mockResolvedValueOnce([{ insertId: 90 }]).mockResolvedValue({ affectedRows: 1 });
    await appendActivityDigest(user, {
      ...digest,
      sourceType: 'chatgpt-local-sync',
      sourceExternalId: 'conversation-semantic',
      idempotencyKey: 'local-conversation-semantic',
      localFacts: [{ dateKey: '2026-08-31', category: 'engineering', title: '完成PlainList scheduler', completed: true }],
      dailySemanticFacts: [{
        topic: 'PlainList',
        status: 'completed',
        summary: '完成了 PlainList scheduler 的 stale lease 修复，并补了回归测试。',
        dateKey: '2026-08-31',
        sourceConversationId: 'conversation-semantic',
      }],
    });
    const sourceInsert = query.mock.calls.find(([sql]) => /INSERT INTO activity_sources/i.test(String(sql)));
    expect(JSON.stringify(sourceInsert?.[1])).toMatch(/stale lease 修复/);
    const factInserts = query.mock.calls.filter(([sql]) => /INSERT INTO activity_facts/i.test(String(sql)));
    expect(factInserts).toHaveLength(1);
    expect(factInserts[0]?.[1]).toContain('完成PlainList scheduler');
    expect(factInserts[0]?.[1]?.[5]).toBe('完成PlainList scheduler');
    expect(factInserts[0]?.[1]?.[6]).toMatch(/stale lease 修复/);
  });
});

it('rolls back hash, partial facts and invalidation together so the same payload can be replayed', async () => {
  query.mockReset().mockResolvedValueOnce([[]]).mockResolvedValueOnce([{ insertId: 81 }])
    .mockResolvedValueOnce([{ affectedRows: 1 }]).mockRejectedValueOnce(new Error('second fact failed'));
  await expect(appendActivityDigest(user, digest)).rejects.toThrow('second fact failed');
  expect(tx.rollback).toHaveBeenCalledTimes(1);
  expect(tx.commit).not.toHaveBeenCalled();
  expect(tx.release).toHaveBeenCalledTimes(1);
  query.mockResolvedValueOnce([[]]).mockResolvedValueOnce([{ insertId: 81 }]).mockResolvedValue([{ affectedRows: 1 }]);
  await expect(appendActivityDigest(user, digest)).resolves.toMatchObject({ sourceId: 81, factCount: 4 });
  expect(tx.commit).toHaveBeenCalledTimes(1);
  expect(tx.release).toHaveBeenCalledTimes(2);
});

it('queues both old and new semantic-only dates and invalidates related caches before commit', async () => {
  query.mockReset().mockResolvedValueOnce([[{ id: 51, content_hash: 'old', status: 'active' }]])
    .mockResolvedValueOnce([[{ date_key: '2026-09-02' }]]).mockResolvedValue([{ affectedRows: 1 }]);
  const payload = { ...digest, sourceType: 'chatgpt-local-sync', dailySemanticFacts: [
    { topic: 'PlainList', status: 'progress', dateKey: '2026-09-03', summary: '继续推进过期租约重试测试。' },
  ] };
  const result = await appendActivityDigest(user, payload);
  expect(result.affectedDates).toEqual(['2026-08-30', '2026-09-02', '2026-09-03']);
  const queued = query.mock.calls.find(([sql]) => sql.includes('INSERT INTO activity_recompute_queue'));
  expect(queued?.[1].flat(3)).toEqual(expect.arrayContaining(['2026-09-02', '2026-09-03']));
  expect(query.mock.calls.some(([sql]) => sql.includes('UPDATE weekly_review_snapshots'))).toBe(true);
  expect(tx.commit).toHaveBeenCalledOnce();
});

it('an unchanged replay exposes pending dates until reconciliation finishes', async () => {
  const local = { ...digest, sourceType: 'chatgpt-local-sync' };
  query.mockReset().mockResolvedValueOnce([[{ id: 44, status: 'active', content_hash: canonicalHash(local), schema_version: 'v2' }]])
    .mockResolvedValueOnce([[{ date_key: '2026-08-30' }]]);
  const result = await appendActivityDigest(user, local);
  expect(result).toEqual({ sourceId: 44, factCount: 0, created: false, affectedDates: ['2026-08-30'] });
  expect(query.mock.calls.every(([sql]) => /^\s*SELECT/.test(sql))).toBe(true);
});

it('does not revive a user-excluded day when the conversation changes later', async () => {
  query.mockReset().mockResolvedValueOnce([[{ id: 55, content_hash: 'older', status: 'active', excluded_dates: ['2026-09-01'] }]])
    .mockResolvedValueOnce([[]]).mockResolvedValue([{ affectedRows: 1 }]);
  const result = await appendActivityDigest(user, { ...digest, sourceType: 'chatgpt-local-sync',
    localFacts: ['2026-09-01', '2026-09-02'].map(dateKey => ({ dateKey, title: '重构', completed: false, category: 'engineering' })),
    dailySemanticFacts: [{ topic: 'PlainList', status: 'completed', dateKey: '2026-09-01', summary: '完成了回归测试的准备工作。' }],
  });
  expect(result).toMatchObject({ factCount: 1, affectedDates: ['2026-09-02'] });
  expect(query.mock.calls.filter(([sql]) => /INSERT INTO activity_facts/i.test(sql)).map(([, values]) => values[2])).toEqual(['2026-09-02']);
});

it('removing a local source invalidates journals, activity context, snapshots and settings for its old days', async () => {
  query.mockReset().mockResolvedValueOnce([[{ date_key: '2026-09-04', source_type: 'chatgpt-local-sync' }]])
    .mockResolvedValue([{ affectedRows: 1 }]);
  await deleteActivitySource(user, { id: 44 });
  for (const table of ['chatgpt_daily_journals', 'weekly_activity_intelligence', 'daily_activity_digests', 'weekly_review_snapshots', 'user_settings', 'activity_recompute_queue']) {
    expect(query.mock.calls.some(([sql]) => sql.includes(table))).toBe(true);
  }
  expect(tx.commit).toHaveBeenCalledOnce();
});

it('materializes old semantic-only days as activity facts and avoids manufacturing activity for empty local digests', async () => {
  const days = Array.from({ length: 8 }, (_, n) => '2026-09-0' + (n + 1));
  const local = { ...digest, sourceType: 'chatgpt-local-sync', localFacts: days.slice(0, 3).map(dateKey => ({
    dateKey, category: 'engineering', title: '完成测试', completed: true,
  })), dailySemanticFacts: days.map(dateKey => ({
    dateKey, topic: '测试', status: 'completed', summary: '完成了代码回归测试。',
  })) };
  query.mockReset().mockResolvedValueOnce([[]]).mockResolvedValueOnce([{ insertId: 42 }]).mockResolvedValue([{ affectedRows: 1 }]);
  await expect(appendActivityDigest(user, local)).resolves.toMatchObject({ factCount: 8, affectedDates: days });
  const inserts = query.mock.calls.filter(([sql]) => sql.includes('INSERT INTO activity_facts'));
  expect(inserts.map(([, args]) => args[2])).toEqual(days);
  query.mockReset().mockResolvedValueOnce([[]]).mockResolvedValueOnce([{ insertId: 44 }]).mockResolvedValue([{ affectedRows: 1 }]);
  await expect(appendActivityDigest(user, { ...local, localFacts: [], dailySemanticFacts: [], activities: [], outputs: [] }))
    .resolves.toMatchObject({ factCount: 0, affectedDates: [] });
});
