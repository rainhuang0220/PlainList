import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const query = vi.fn();

vi.mock('../../db/pool', () => ({
  pool: { getConnection: async () => ({ query, beginTransaction: vi.fn(), commit: vi.fn(), rollback: vi.fn(), release: vi.fn() }) },
}));

import { upsertReview } from './service';

const user = { id: 1, username: 'rain', isAdmin: false };

describe('upsertReview write window', () => {
  beforeEach(() => {
    query.mockReset();
    query.mockResolvedValue([{ affectedRows: 1 }]);
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-29T00:02:00+08:00'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('refuses an unversioned save even when an old client sends an empty document', async () => {
    await expect(upsertReview(user, { date: '2026-08-29' }, { content: '' }))
      .rejects.toMatchObject({ status: 428 });
    expect(query).not.toHaveBeenCalled();
  });

  it.each([null, -1, '0', 1.5, 2 ** 32])('refuses an invalid version %s before writing', async version => {
    await expect(upsertReview(user, { date: '2026-08-29' }, { version, content: '' })).rejects.toThrow();
    expect(query).not.toHaveBeenCalled();
  });

  it('allows today in the application timezone', async () => {
    await expect(upsertReview(user, { date: '2026-08-29' }, { version: 0, content: '今天开始做实验分析。' }))
      .resolves.toEqual({ ok: true, version: 1 });
    expect(query.mock.calls.filter(([sql]) => sql.includes('INSERT INTO daily_reviews'))).toHaveLength(1);
    expect(query.mock.calls[1][0]).toMatch(/UPDATE weekly_review_snapshots/);
    expect(query.mock.calls[1][1]).toEqual(query.mock.calls[0][1].slice(0, 2));
    expect(query.mock.calls[2][1]).toEqual([1, ['weekly_ai_summary:2026-08-24']]);
    expect(query.mock.calls[0][1]).toEqual([1, '2026-08-29', '今天开始做实验分析。']);
  });

  it('allows yesterday so a midnight flush can finish', async () => {
    await upsertReview(user, { date: '2026-08-28' }, { version: 0, content: '今天完成了论文实验。' });
    expect(query.mock.calls.filter(([sql]) => sql.includes('INSERT INTO daily_reviews'))).toHaveLength(1);
    expect(query.mock.calls[1][0]).toMatch(/UPDATE weekly_review_snapshots/);
    expect(query.mock.calls[1][1]).toEqual(query.mock.calls[0][1].slice(0, 2));
    expect(query.mock.calls[2][1]).toEqual([1, ['weekly_ai_summary:2026-08-24']]);
    expect(query.mock.calls[0][1]).toEqual([1, '2026-08-28', '今天完成了论文实验。']);
  });

  it('clears an existing day only with an exact revision and returns its successor', async () => {
    await expect(upsertReview(user, { date: '2026-08-29' }, { content: '', version: 7 }))
      .resolves.toEqual({ ok: true, version: 8 });
    expect(query.mock.calls[0][0]).toMatch(/UPDATE daily_reviews[\s\S]*WHERE user_id = \? AND review_date = \? AND version = \?/);
    expect(query.mock.calls[0][1]).toEqual(['', 1, '2026-08-29', 7]);
    expect(query.mock.calls[1][0]).toMatch(/UPDATE weekly_review_snapshots/);
  });

  it('a stale update cannot erase a concurrent edit or invalidate its summary', async () => {
    query.mockResolvedValueOnce([{ affectedRows: 0 }]).mockResolvedValueOnce([[{ version: 3, content: '另一台设备' }]]);
    await expect(upsertReview(user, { date: '2026-08-29' }, { content: '', version: 2 }))
      .rejects.toMatchObject({ status: 409 });
    expect(query).toHaveBeenCalledTimes(2);
  });

  it.each([0, 2])('acknowledges a retry after losing a successful response at v%s without another change', async version => {
    if (version === 0) query.mockRejectedValueOnce({ code: 'ER_DUP_ENTRY' });
    else query.mockResolvedValueOnce([{ affectedRows: 0 }]);
    const content = '确认后的字';
    query.mockResolvedValueOnce([[{ version: version + 1, content }]]);
    await expect(upsertReview(user, { date: '2026-08-29' }, { content, version }))
      .resolves.toEqual({ ok: true, version: version + 1 });
    expect(query).toHaveBeenCalledTimes(2);
  });

  it('does not mistake a later identical body for a retry', async () => {
    query.mockResolvedValueOnce([{ affectedRows: 0 }]).mockResolvedValueOnce([[{ version: 5, content: '原文' }]]);
    await expect(upsertReview(user, { date: '2026-08-29' }, { content: '原文', version: 2 }))
      .rejects.toMatchObject({ status: 409 });
  });

  it('rejects older dates', async () => {
    await expect(
      upsertReview(user, { date: '2026-08-20' }, { content: '历史' }),
    ).rejects.toMatchObject({ status: 403 });
    expect(query).not.toHaveBeenCalled();
  });

  it('rejects future dates', async () => {
    await expect(
      upsertReview(user, { date: '2026-08-30' }, { content: '明天' }),
    ).rejects.toMatchObject({ status: 403 });
    expect(query).not.toHaveBeenCalled();
  });
});
