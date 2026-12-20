import { describe, expect, it, vi } from 'vitest';
const query = vi.hoisted(() => vi.fn());
vi.mock('../../db/pool', () => ({ pool: { query } }));
import { listReviewEntries, listReviewIndex, listReviews } from './service';

const user = { id: 21, username: 'reader', isAdmin: false };
const range = { from: '2024-01-01', to: '2024-12-31' };
describe('annual review index', () => {
  it('restricts by signed-in user and indexed dates, uses literal search and only projects a preview', async () => {
    query.mockResolvedValueOnce([[{
      review_date: '2024-02-29', preview: 'first line', version: 5, matches: 1, content: 'private body',
    }, {
      review_date: new Date(2024, 10, 1), preview: 'another entry', version: 2, matches: 0,
    }]]);
    const rows = await listReviewIndex(user, { ...range, query: '  30%_  ', userId: 17 });
    expect(rows).toEqual([
      { dateKey: '2024-02-29', preview: 'first line', version: 5, matches: true },
      { dateKey: '2024-11-01', preview: 'another entry', version: 2, matches: false },
    ]);
    const [sql, args] = query.mock.calls[0];
    expect(sql).toMatch(/LEFT\(.+?,\s*80\)/is);
    expect(sql).toMatch(/LOCATE\(/);
    expect(sql).toMatch(/WHERE user_id = \? AND review_date BETWEEN \? AND \?/);
    expect(args).toEqual(['30%_', 21, range.from, range.to]);
  });
  it.each([
    { ...range, to: '2025-01-01' },
    { ...range, to: '2023-01-01' },
    { ...range, from: '2024-02-30' },
  ])('rejects invalid or multi-year indexes before SQL', async input => {
    query.mockClear();
    await expect(listReviewIndex(user, input)).rejects.toThrow();
    expect(query).not.toHaveBeenCalled();
  });
});

it('returns the revision of a cleared day while preserving legacy text-only reads', async () => {
  const rows = [
    { review_date: '2024-01-01', content: '', version: 6 },
    { review_date: new Date(2024, 1, 29), content: '完整正文', version: 2 },
  ];
  query.mockResolvedValueOnce([rows]).mockResolvedValueOnce([rows]);
  await expect(listReviewEntries(user, range)).resolves.toEqual({
    entries: {
      '2024-01-01': { content: '', version: 6 },
      '2024-02-29': { content: '完整正文', version: 2 },
    },
  });
  await expect(listReviews(user, range)).resolves.toEqual({ '2024-01-01': '', '2024-02-29': '完整正文' });
});
