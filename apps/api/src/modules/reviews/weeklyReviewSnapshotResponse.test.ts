import { beforeEach, describe, expect, it, vi } from 'vitest';

const query = vi.hoisted(() => vi.fn());

vi.mock('../../db/pool', () => ({ pool: { query } }));

import { getCurrentWeeklyReviewSnapshot } from './weeklyReviewSnapshot';

const user = { id: 7, username: 'review-reader', isAdmin: false };
const content = {
  overall: '稳定推进',
  summary: '完成了关键任务',
  comparison: '较上周更稳定',
  positive: '有清晰证据',
  concerns: '仍需观察',
  nextFocus: ['继续推进'],
};

function row(status: 'generating' | 'ready' | 'error', errorMessage: string | null = null) {
  return {
    user_id: 7,
    review_as_of_date: '2026-09-01',
    window_start_date: '2026-08-31',
    window_end_date: '2026-08-31',
    status,
    content_json: status === 'ready' ? JSON.stringify(content) : null,
    generated_at: status === 'ready' ? '2026-09-01T00:10:00.000Z' : null,
    model: status === 'ready' ? 'safe-model' : null,
    provider: status === 'ready' ? 'openai' : null,
    error_message: errorMessage,
    attempt_count: status === 'error' ? 2 : 1,
  };
}

describe('current weekly review response', () => {
  beforeEach(() => vi.clearAllMocks());

  it('never exposes a terminal scheduler error when no ready fallback exists', async () => {
    query
      .mockResolvedValueOnce([[row('error', 'review generation lease expired after maximum attempts')]])
      .mockResolvedValueOnce([[]])
      .mockResolvedValueOnce([[{ source_count: 1 }]])
      .mockResolvedValueOnce([[{
        value: JSON.stringify({
          provider: 'openai', baseUrl: 'https://example.com/v1', model: 'safe-model', apiKey: 'safe-test-key', timeoutMs: 60_000,
        }),
      }]]);

    const result = await getCurrentWeeklyReviewSnapshot(user);

    expect(result.reason).toBe('本期回顾暂不可用');
    expect(JSON.stringify(result)).not.toContain('lease expired');
  });

  it('returns no_data instead of unavailable when the review window has no diary or completed check', async () => {
    query
      .mockResolvedValueOnce([[row('error', '本期回顾暂不可用')]])
      .mockResolvedValueOnce([[]])
      .mockResolvedValueOnce([[{ source_count: 0 }]]);

    const result = await getCurrentWeeklyReviewSnapshot(user);

    expect(result).toMatchObject({ status: 'no_data', notice: 'no_data' });
    expect(result.reason).toBeUndefined();
  });

  it('returns no_provider when source data exists but no review provider is configured', async () => {
    query
      .mockResolvedValueOnce([[row('error', '本期回顾暂不可用')]])
      .mockResolvedValueOnce([[]])
      .mockResolvedValueOnce([[{ source_count: 1 }]])
      .mockResolvedValueOnce([[]]);

    const result = await getCurrentWeeklyReviewSnapshot(user);

    expect(result).toMatchObject({ status: 'no_provider', notice: 'no_provider' });
    expect(result.reason).toBeUndefined();
  });

  it('treats a missing first snapshot with available data as preparing', async () => {
    query
      .mockResolvedValueOnce([[]])
      .mockResolvedValueOnce([[]])
      .mockResolvedValueOnce([[{ source_count: 1 }]])
      .mockResolvedValueOnce([[{
        value: JSON.stringify({ provider: 'openai', baseUrl: 'https://example.com/v1', model: 'safe-model', apiKey: 'safe-test-key' }),
      }]]);

    const result = await getCurrentWeeklyReviewSnapshot(user);

    expect(result).toMatchObject({ status: 'missing', notice: 'preparing' });
  });

  it('treats a generating snapshot without fallback as preparing', async () => {
    query
      .mockResolvedValueOnce([[row('generating')]])
      .mockResolvedValueOnce([[]])
      .mockResolvedValueOnce([[{ source_count: 1 }]])
      .mockResolvedValueOnce([[{
        value: JSON.stringify({ provider: 'openai', baseUrl: 'https://example.com/v1', model: 'safe-model', apiKey: 'safe-test-key' }),
      }]]);

    const result = await getCurrentWeeklyReviewSnapshot(user);

    expect(result).toMatchObject({ status: 'generating', notice: 'preparing' });
  });

  it('marks a previous-ready response as updating while today is generating', async () => {
    query
      .mockResolvedValueOnce([[row('generating')]])
      .mockResolvedValueOnce([[{ ...row('ready'), review_as_of_date: '2026-08-31' }]]);

    const result = await getCurrentWeeklyReviewSnapshot(user);

    expect(result).toMatchObject({ status: 'ready', fallback: true, notice: 'updating', content });
  });

  it('marks a previous-ready response as not updated after today reaches terminal error', async () => {
    query
      .mockResolvedValueOnce([[row('error', 'provider HTTP 401 secret detail')]])
      .mockResolvedValueOnce([[{ ...row('ready'), review_as_of_date: '2026-08-31' }]]);

    const result = await getCurrentWeeklyReviewSnapshot(user);

    expect(result).toMatchObject({ status: 'ready', fallback: true, notice: 'not_updated', content });
    expect(JSON.stringify(result)).not.toContain('401');
  });

  it('returns today\'s ready snapshot without a fallback notice', async () => {
    query.mockResolvedValueOnce([[row('ready')]]);

    const result = await getCurrentWeeklyReviewSnapshot(user);

    expect(result).toMatchObject({ status: 'ready', fallback: false, content });
    expect(result.notice).toBeUndefined();
  });
});

it('recovers the exact old lease and never generates the current window instead', async () => {
  const { recoverExpiredWeeklyReviewSnapshots } = await import('./weeklyReviewSnapshot');
  const asOf = '2026-08-31';
  query.mockReset().mockImplementation(async (sql: string) => {
    if (/FROM weekly_review_snapshots s/.test(sql)) return [[{ id: user.id, username: user.username, is_admin: false, review_as_of_date: asOf }]];
    if (sql.includes('source_count')) return [[{ source_count: 1 }]];
    if (sql.includes('FROM weekly_review_snapshots WHERE')) return [[{ ...row('generating'), review_as_of_date: asOf }]];
    return [{ affectedRows: 0 }];
  });
  await recoverExpiredWeeklyReviewSnapshots();
  const recovery = query.mock.calls.find(([sql]) => sql.includes('FROM weekly_review_snapshots s'));
  expect(recovery?.[0]).toContain('s.review_as_of_date');
  const claims = query.mock.calls.filter(([sql]) => sql.includes('attempt_count = attempt_count + 1'));
  expect(claims).toHaveLength(1);
  expect(claims[0][1].slice(-2)).toEqual([user.id, asOf]);
});
