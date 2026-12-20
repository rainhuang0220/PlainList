import { beforeEach, describe, expect, it, vi } from 'vitest';

const query = vi.fn();
const db = vi.hoisted(() => ({
  beginTransaction: vi.fn(), commit: vi.fn(), rollback: vi.fn(), release: vi.fn(), query: vi.fn(),
}));
vi.mock('../../db/pool', () => ({ pool: {
  query: (...args: unknown[]) => query(...args), getConnection: async () => db,
} }));

import { analyzeUserProfile, loadProfileCorpus, updateUserProfileTrait } from './service';

const admin = { id: 2, username: 'owner', isAdmin: true };
const user = { id: 7, username: 'reader', isAdmin: false };

function emptyQueries() {
  query.mockImplementation(async (sql: string) => {
    expect(String(sql)).not.toMatch(/INTERVAL\s+60|DATE_SUB\s*\(/i);
    if (/INSERT INTO user_profile_runs/i.test(String(sql))) return [{ insertId: 1 }];
    if (/INSERT INTO user_profile_traits|INSERT IGNORE INTO user_profile_evidence|UPDATE user_profile_traits|DELETE FROM user_profile_evidence/i.test(String(sql))) {
      return [{ affectedRows: 1, insertId: 1 }];
    }
    if (/SELECT id FROM user_profile_traits/i.test(String(sql))) return [[{ id: 1 }]];
    return [[]];
  });
}

describe('user profile self-write and history scope', () => {
  beforeEach(() => {
    query.mockReset();
    vi.clearAllMocks();
    db.query.mockImplementation((...args) => query(...args));
  });

  it('keeps edits separate from newly computed suggestions', async () => {
    query.mockResolvedValueOnce([{ affectedRows: 1 }]).mockResolvedValueOnce([[{
      id: 4, trait_key: 'x', title: 'generated', manual_title: 'edited', user_summary: 'personal',
      generated_summary: 'suggestion', impact_ratio: 0.1, manual_impact_ratio: 0, updated_at: '2026-01-01',
    }]]).mockResolvedValueOnce([[]]);
    const trait = await updateUserProfileTrait(user, { id: 4 }, { title: 'edited', impactRatio: 0 });
    expect(query.mock.calls[0][0]).toMatch(/manual_title = .*manual_impact_ratio = /);
    expect(trait).toMatchObject({ title: 'edited', impactRatio: 0, suggestedTitle: 'generated', suggestedImpactRatio: 0.1 });
  });

  it('rolls back the evidence replacement and records a redacted failure outside it', async () => {
    emptyQueries();
    db.query.mockImplementation(async (sql, params) => {
      if (/INSERT INTO user_profile_runs/i.test(sql)) throw new Error('sensitive-content');
      return query(sql, params);
    });
    await expect(analyzeUserProfile(user, {})).rejects.toThrow();
    expect(db.query.mock.calls.some(([sql]) => /DELETE FROM user_profile_evidence/i.test(sql))).toBe(true);
    expect(db.rollback).toHaveBeenCalledOnce();
    expect(db.commit).not.toHaveBeenCalled();
    expect(db.release).toHaveBeenCalledOnce();
    expect(JSON.stringify(query.mock.calls)).not.toContain('sensitive-content');
  });

  it('loads all available history without a 60-day cutoff', async () => {
    emptyQueries();
    await loadProfileCorpus(2);
    const sql = query.mock.calls.map(([statement]) => String(statement)).join('\n');
    expect(sql).toMatch(/activity_goals/);
    expect(sql).toMatch(/daily_reviews/);
    expect(sql).toMatch(/chatgpt_daily_journals/);
    expect(sql).toMatch(/activity_facts/);
    expect(sql).toContain('p.deleted_at IS NULL');
    expect(sql).toContain('c.check_date < p.stopped_from');
    expect(sql).not.toMatch(/INTERVAL\s+60|DATE_SUB\s*\(/i);
    expect(sql).not.toMatch(/BETWEEN \? AND \?/);
  });

  it('lets an admin generate and persist their own profile', async () => {
    emptyQueries();
    const result = await analyzeUserProfile(admin, {});
    expect(result.ok).toBe(true);
    const deleted = query.mock.calls.find(([sql]) => /DELETE FROM user_profile_evidence/i.test(String(sql)));
    expect(deleted?.[1]?.[0]).toBe(2);
    expect(JSON.stringify(query.mock.calls)).not.toContain('99');
  });

  it('lets a normal user generate their own profile', async () => {
    emptyQueries();
    const result = await analyzeUserProfile(user, { days: 60 });
    expect(result.ok).toBe(true);
    expect(query.mock.calls.some(([sql]) => /INTERVAL\s+60|DATE_SUB\s*\(/i.test(String(sql)))).toBe(false);
  });

  it('rejects a caller-supplied userId', async () => {
    await expect(analyzeUserProfile(user, { userId: 99 })).rejects.toThrow();
    expect(query).not.toHaveBeenCalled();
  });

  it('lets an admin update their own trait and still scopes the write to session user id', async () => {
    query
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([[{
        id: 4, trait_key: 'user_portrait', title: '用户画像', generated_summary: '长期做 PlainList',
        user_summary: '继续做 PlainList', impact_ratio: 0.5, confidence: 0.5, support_count: 1, enabled: 1,
        last_evidence_date: '2026-09-01', updated_at: '2026-09-02T00:00:00.000Z',
      }]])
      .mockResolvedValueOnce([[]]);

    const updated = await updateUserProfileTrait(admin, { id: 4 }, { userSummary: '继续做 PlainList' });
    expect(updated.userSummary).toBe('继续做 PlainList');
    const updateCall = query.mock.calls.find(([sql]) => /UPDATE user_profile_traits SET/i.test(String(sql)));
    expect(updateCall?.[1]?.at(-1)).toBe(2);
    expect(JSON.stringify(query.mock.calls)).not.toContain('99');
  });
});

it('rejects stale analysis before replacing evidence when a source changes during the corpus read', async () => {
  vi.clearAllMocks();
  query.mockReset().mockImplementation(async (sql: string) => {
    if (/SELECT revision FROM user_profile_corpus/.test(sql)) return [[{ revision: /FOR UPDATE/.test(sql) ? 42 : 41 }]];
    if (/FROM activity_facts/.test(sql)) return [[{ date_key: '2026-09-01', title: '撤销 XYZ' }]];
    return [[]];
  });
  db.query.mockImplementation((...args) => query(...args));
  await expect(analyzeUserProfile(user, {})).rejects.toMatchObject({ status: 409 });
  expect(db.rollback).toHaveBeenCalledOnce();
  expect(query.mock.calls.some(([sql]) => /DELETE FROM user_profile_evidence|SET analyzed_revision/.test(sql))).toBe(false);
  expect(JSON.stringify(query.mock.calls)).not.toContain('XYZ');
});

it('removes evidence and suggestions but keeps user fields when a corpus is stale or has no support', async () => {
  const { loadEnabledProfileTraitsForIntake, listUserProfile } = await import('./service');
  for (const [support_count, current_corpus] of [[3, 0], [0, 1]]) {
    query.mockReset().mockImplementation(async (sql: string) => {
      if (/SELECT id, trait_key/.test(sql)) return [[{
        id: 8, trait_key: 'user_portrait', title: '用户画像', generated_summary: 'XYZ', user_summary: '手动',
        manual_title: '编辑标题', manual_impact_ratio: 0.25, support_count, current_corpus, enabled: 1,
      }]];
      if (/FROM user_profile_evidence/.test(sql)) return [[{ id: 4, trait_id: 8, excerpt: 'XYZ' }]];
      return [[]];
    });
    const page = await listUserProfile(user);
    expect(JSON.stringify(page)).not.toContain('XYZ');
    expect(page.traits[0]).toMatchObject({ effectiveSummary: '手动', title: '编辑标题', impactRatio: 0.25, evidence: [] });
    await expect(loadEnabledProfileTraitsForIntake(user.id)).resolves.toEqual([]);
  }
});
