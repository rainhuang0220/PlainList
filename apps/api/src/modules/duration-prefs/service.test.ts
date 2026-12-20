import { beforeEach, describe, expect, it, vi } from 'vitest';

const query = vi.fn();

vi.mock('../../db/pool', () => ({
  pool: { query: (...args: unknown[]) => query(...args) },
}));

import { getDurationChartPrefs, upsertDurationChartPrefs } from './service';

const user = { id: 1, username: 't', isAdmin: false };

describe('duration chart prefs service', () => {
  beforeEach(() => {
    query.mockReset();
  });

  it('get returns empty defaults when no row', async () => {
    query.mockResolvedValueOnce([[]]);

    await expect(
      getDurationChartPrefs(user, { scope: 'week', scopeKey: '2026-W33' }),
    ).resolves.toEqual({ hiddenPlanIds: [], merges: [], version: 0 });
  });

  it('get maps stored json prefs', async () => {
    query.mockResolvedValueOnce([[{
      version: 1,
      hidden_plan_ids: [3, 5],
      merges: [{ label: '学习', planIds: [1, 2] }],
    }]]);

    await expect(
      getDurationChartPrefs(user, { scope: 'month', scopeKey: '2026-08' }),
    ).resolves.toEqual({
      version: 1,
      hiddenPlanIds: [3, 5],
      merges: [{ label: '学习', planIds: [1, 2] }],
    });
  });

  it('put upserts and returns body', async () => {
    query.mockResolvedValueOnce([{ affectedRows: 1 }]);

    const body = {
      version: 0,
      hiddenPlanIds: [9],
      merges: [{ label: '运动', planIds: [4, 5] }],
    };

    await expect(
      upsertDurationChartPrefs(user, { scope: 'year', scopeKey: '2026' }, body),
    ).resolves.toEqual({ ...body, version: 1 });

    expect(query).toHaveBeenCalledWith(
      expect.stringMatching(/INSERT INTO duration_chart_prefs/i),
      [1, 'year', '2026', JSON.stringify([9]), JSON.stringify(body.merges)],
    );
  });

  const scope = { scope: 'week', scopeKey: '2026-W52' };
  const prefs = { hiddenPlanIds: [1], merges: [{ label: 'read', planIds: [2, 3] }] };

  it('uses version zero for uninitialized preferences and returns stored revisions', async () => {
    query.mockResolvedValueOnce([[]]).mockResolvedValueOnce([[{
      hidden_plan_ids: '[1]', merges: prefs.merges, version: 4,
    }]]);
    expect(await getDurationChartPrefs(user, scope)).toEqual({ hiddenPlanIds: [], merges: [], version: 0 });
    expect(await getDurationChartPrefs(user, scope)).toEqual({ ...prefs, version: 4 });
    expect(query.mock.calls[1][0]).toMatch(/SELECT [\s\S]*version\s+FROM duration_chart_prefs/);
  });

  it('fails closed for missing or invalid revisions', async () => {
    for (const version of [undefined, -1, 1.5, '1']) {
      await expect(upsertDurationChartPrefs(user, scope, { ...prefs, version })).rejects.toThrow();
    }
    expect(query).not.toHaveBeenCalled();
  });

  it('inserts once and treats racing first writes as conflicts', async () => {
    query.mockResolvedValueOnce([{ affectedRows: 1 }]).mockRejectedValueOnce({ code: 'ER_DUP_ENTRY' })
      .mockRejectedValueOnce(new Error('offline'));
    const write = () => upsertDurationChartPrefs(user, scope, { ...prefs, version: 0 });
    expect(await write()).toEqual({ ...prefs, version: 1 });
    expect(query.mock.calls[0][0]).toMatch(/INSERT INTO duration_chart_prefs/);
    expect(query.mock.calls[0][0]).not.toMatch(/ON DUPLICATE/);
    await expect(write()).rejects.toMatchObject({ status: 409 });
    await expect(write()).rejects.toThrow('offline');
  });

  it('conditionally updates a single user and scope, refusing stale revisions', async () => {
    query.mockResolvedValueOnce([{ affectedRows: 1 }]).mockResolvedValueOnce([{ affectedRows: 0 }]);
    const write = () => upsertDurationChartPrefs(user, scope, { ...prefs, version: 4 });
    expect(await write()).toEqual({ ...prefs, version: 5 });
    expect(query.mock.calls[0][0]).toMatch(/version = version \+ 1\s+WHERE user_id = \? AND scope = \? AND scope_key = \? AND version = \?/);
    expect(query.mock.calls[0][1].slice(-4)).toEqual([1, 'week', '2026-W52', 4]);
    await expect(write()).rejects.toMatchObject({ status: 409 });
  });
});
