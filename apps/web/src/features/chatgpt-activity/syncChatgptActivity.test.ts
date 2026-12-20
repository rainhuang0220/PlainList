import { describe, expect, it, vi } from 'vitest';
import { syncChatgptActivity } from './syncChatgptActivity';

describe('automatic ChatGPT activity sync', () => {
  it('checkpoints conversations, reconciles affected days, and never forwards raw messages', async () => {
    const digest = {
      sourceType: 'chatgpt-local-sync', sourceExternalId: 'conversation-1', idempotencyKey: 'conversation-stable-1',
      dateKey: '2026-09-01', occurredAt: '2026-09-01T10:00:00.000Z', summary: 'compact', activities: ['推进工程工作'],
      outputs: [], learnings: [], decisions: [], unresolved: [], localFacts: [{ dateKey: '2026-09-01', category: 'engineering', title: '推进工程工作', completed: false }], candidateGoalRelations: [],
    };
    const scan = vi.fn().mockResolvedValue({ status: 'enabled', checked: 1, changed: 1, skipped: 0, bootstrap: true, digests: [{ hash: 'hash-1', digest }] });
    const acknowledge = vi.fn().mockResolvedValue({ ok: true });
    const postDigest = vi.fn().mockResolvedValue({ factCount: 1, affectedDates: ['2026-09-01'] });
    const reconcile = vi.fn().mockResolvedValue({ journals: [] });

    const result = await syncChatgptActivity({ userScope: 'reader', reason: 'startup', scan, acknowledge, postDigest, reconcile });

    expect(result.activities).toBe(1);
    expect(acknowledge).toHaveBeenNthCalledWith(1, 'reader', [{ conversationId: 'conversation-1', hash: 'hash-1', updatedAt: '2026-09-01T10:00:00.000Z' }], expect.any(Object), { bootstrapComplete: false });
    expect(acknowledge.mock.calls[0][2]).toMatchObject({ processed: 1, journalDays: 1, historicalBootstrap: true, dateFrom: '2026-09-01', dateTo: '2026-09-01' });
    expect(acknowledge).toHaveBeenLastCalledWith('reader', [], expect.any(Object), { bootstrapComplete: true });
    const payload = reconcile.mock.calls[0][0];
    expect(payload.affectedDates).toEqual(['2026-09-01']);
    expect(payload.historicalBootstrap).toBe(true);
    expect(JSON.stringify(payload)).not.toMatch(/messages|transcript|cookie|session/i);
  });

  it('keeps successful checkpoints and leaves bootstrap incomplete when a later provider request fails', async () => {
    const item = (id: string) => ({
      hash: `hash-${id}`,
      digest: { sourceExternalId: id, occurredAt: '2026-09-01T10:00:00.000Z' },
    });
    const scan = vi.fn().mockResolvedValue({
      status: 'enabled', checked: 2, changed: 2, skipped: 0, bootstrap: true,
      digests: [item('one'), item('two')],
    });
    const acknowledge = vi.fn().mockResolvedValue({ ok: true });
    const postDigest = vi.fn().mockImplementation((digest: any) => digest.sourceExternalId === 'one'
      ? Promise.resolve({ factCount: 1, affectedDates: ['2026-09-01'] })
      : Promise.reject(Object.assign(new Error('provider unavailable'), { status: 503 })));

    await expect(syncChatgptActivity({
      userScope: 'reader', reason: 'startup', scan, acknowledge, postDigest,
      reconcile: vi.fn(), sleep: vi.fn().mockResolvedValue(undefined), concurrency: 1,
    })).rejects.toThrow('provider unavailable');

    expect(acknowledge).toHaveBeenCalledTimes(1);
    expect(acknowledge.mock.calls[0][1][0].conversationId).toBe('one');
    expect(postDigest).toHaveBeenCalledTimes(4); // one success + three bounded attempts
  });

  it('can pause a bootstrap after a checkpoint and resume it on the next scan', async () => {
    const controller = new AbortController();
    const digests = ['one', 'two'].map((id) => ({ hash: `hash-${id}`, digest: { sourceExternalId: id, occurredAt: '2026-09-01T10:00:00.000Z' } }));
    const acknowledge = vi.fn().mockImplementation(async () => { controller.abort(); return { ok: true }; });
    const postDigest = vi.fn().mockResolvedValue({ factCount: 1, affectedDates: ['2026-09-01'] });

    await expect(syncChatgptActivity({
      userScope: 'reader', reason: 'startup', signal: controller.signal, concurrency: 1,
      scan: vi.fn().mockResolvedValue({ status: 'enabled', checked: 2, changed: 2, skipped: 0, bootstrap: true, digests }),
      acknowledge, postDigest, reconcile: vi.fn(),
    })).rejects.toMatchObject({ name: 'AbortError' });

    expect(postDigest).toHaveBeenCalledTimes(1);
    expect(acknowledge).toHaveBeenCalledTimes(1);
  });
});

describe('desktop session cancellation', () => {
  function setup() {
    const controller = new AbortController();
    const input = {
      signal: controller.signal, userScope: 'session-ticket', reason: 'startup',
      scan: vi.fn().mockResolvedValue({
        status: 'enabled', checked: 1, changed: 1, skipped: 0, bootstrap: true,
        digests: [{ hash: 'hash1', digest: { sourceExternalId: 'one' } }],
      }),
      acknowledge: vi.fn().mockResolvedValue({ ok: true }),
      postDigest: vi.fn().mockResolvedValue({ factCount: 1, affectedDates: [] }),
      reconcile: vi.fn().mockResolvedValue({}),
      sleep: vi.fn().mockResolvedValue(undefined),
    };
    return { input, controller };
  }

  it('does not scan after logout', async () => {
    const { input, controller } = setup();
    controller.abort();
    await expect(syncChatgptActivity(input)).rejects.toMatchObject({ name: 'AbortError' });
    expect(input.scan).not.toHaveBeenCalled();
  });

  it('never retries a previous account digest after logout during backoff', async () => {
    const { input, controller } = setup();
    input.postDigest.mockRejectedValueOnce(new Error('provider unavailable'));
    input.sleep.mockImplementation(async () => controller.abort());
    await expect(syncChatgptActivity(input)).rejects.toMatchObject({ name: 'AbortError' });
    expect(input.postDigest).toHaveBeenCalledTimes(1);
    expect(input.acknowledge).not.toHaveBeenCalled();
  });

  it.each(['postDigest', 'reconcile'] as const)('rejects late %s without persisting more progress', async (step) => {
    const { input, controller } = setup();
    input[step].mockImplementation(async () => {
      controller.abort();
      return { factCount: 1, affectedDates: [] };
    });
    await expect(syncChatgptActivity(input)).rejects.toMatchObject({ name: 'AbortError' });
    expect(input.acknowledge).toHaveBeenCalledTimes(step === 'postDigest' ? 0 : 1);
  });

  it('leaves bootstrap pending when the directory is unavailable', async () => {
    const { input } = setup();
    input.scan.mockResolvedValue({ status: 'unavailable', bootstrap: true, digests: [] });
    await syncChatgptActivity(input);
    expect(input.reconcile).not.toHaveBeenCalled();
    expect(input.acknowledge).not.toHaveBeenCalled();
  });
});

it('retries typed transport failures and includes semantic-only dates in the sync summary', async () => {
  const postDigest = vi.fn().mockRejectedValueOnce({ kind: 'network' }).mockRejectedValueOnce({ kind: 'timeout' })
    .mockResolvedValue({ factCount: 1, affectedDates: ['2026-09-01', '2026-09-04'] });
  const result = await syncChatgptActivity({
    userScope: 'session', reason: 'startup', acknowledge: vi.fn(), reconcile: vi.fn(), sleep: vi.fn(), postDigest,
    scan: vi.fn().mockResolvedValue({ status: 'enabled', checked: 1, changed: 1, skipped: 0, digests: [{ hash: 'one',
      digest: { sourceExternalId: 'one', dateKey: '2026-09-01', dailySemanticFacts: [{ dateKey: '2026-09-04' }] } }] }),
  });
  expect(postDigest).toHaveBeenCalledTimes(3);
  expect(result).toMatchObject({ dateFrom: '2026-09-01', dateTo: '2026-09-04' });
});

it('settles in-flight checkpoints before reporting a partial failure and stops scheduling new digests', async () => {
  let release!: (result: { factCount: number; affectedDates: string[] }) => void;
  const inFlight = new Promise<{ factCount: number; affectedDates: string[] }>(resolve => { release = resolve; });
  const postDigest = vi.fn().mockRejectedValueOnce(new Error('invalid')).mockReturnValueOnce(inFlight)
    .mockResolvedValue({ factCount: 1, affectedDates: [] });
  const acknowledge = vi.fn();
  const reconcile = vi.fn();
  const digests = ['bad', 'sent', 'queued'].map(id => ({ hash: id, digest: { sourceExternalId: id } }));
  const result = syncChatgptActivity({
    userScope: 'session', reason: 'startup', acknowledge, reconcile, postDigest, concurrency: 2,
    scan: vi.fn().mockResolvedValue({ status: 'enabled', checked: 3, changed: 3, skipped: 0, digests }),
  }).catch((error: Error) => ({ error, checkpoints: acknowledge.mock.calls.length }));
  await vi.waitFor(() => expect(postDigest).toHaveBeenCalledTimes(2));
  release({ factCount: 1, affectedDates: [] });
  expect(await result).toMatchObject({ error: new Error('invalid'), checkpoints: 1 });
  expect(postDigest).toHaveBeenCalledTimes(2);
  expect(reconcile).not.toHaveBeenCalled();
});

it.each([4, 9, 30])('uploads %i days within the compact contract and checkpoints the whole conversation once', async length => {
  const { appendActivityDigestSchema } = await import('@plainlist/shared');
  const days = Array.from({ length }, (_, n) => '2026-09-' + String(n + 1).padStart(2, '0'));
  const digest = {
    sourceType: 'chatgpt-local-sync', sourceExternalId: 'conversation', idempotencyKey: 'stable-local-conversation',
    dateKey: days.at(-1), occurredAt: days.at(-1) + 'T06:00:00Z', summary: '压缩事实',
    localFacts: days.map(dateKey => ({ dateKey, category: 'engineering', title: '完成代码', completed: true })),
    dailySemanticFacts: days.map(dateKey => ({ dateKey, topic: '代码', status: 'completed', summary: '完成了代码回归测试。' })),
    outputs: days.map(() => '完成代码'), activities: days.map(() => '完成代码'),
  };
  const posted: string[] = [];
  const acknowledge = vi.fn(async () => { expect(posted).toEqual(days); });
  const scan = vi.fn().mockResolvedValue({ status: 'enabled', checked: 1, changed: 1, skipped: 0, digests: [{ hash: 'a'.repeat(64), digest }] });
  await syncChatgptActivity({ userScope: 'ticket', reason: 'manual', scan, acknowledge, reconcile: vi.fn(),
    postDigest: async body => {
      const parsed = appendActivityDigestSchema.parse(body);
      const sent = parsed.localFacts!.map(fact => fact.dateKey);
      expect(sent).toEqual(parsed.dailySemanticFacts!.map(fact => fact.dateKey));
      posted.push(...sent);
      return { factCount: sent.length, affectedDates: sent };
    } });
  expect(acknowledge).toHaveBeenCalledTimes(2);
  if (length > 6) {
    acknowledge.mockClear();
    const upload = vi.fn().mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('interrupted'));
    await expect(syncChatgptActivity({ userScope: 'ticket', reason: 'manual', scan, acknowledge,
      reconcile: vi.fn(), postDigest: upload })).rejects.toThrow('interrupted');
    expect(acknowledge).not.toHaveBeenCalled();
  }
});
