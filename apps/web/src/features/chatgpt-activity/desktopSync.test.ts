import { describe, expect, it, vi } from 'vitest';
import { startDesktopSync, syncTicket } from './desktopSync';

function setup() {
  const target = new EventTarget();
  const unsubscribe = vi.fn();
  const bridge = {
    activate: vi.fn().mockResolvedValue('alice-ticket'),
    stop: vi.fn().mockResolvedValue(undefined),
    onSyncRequested: vi.fn().mockReturnValue(unsubscribe),
    scan: vi.fn().mockResolvedValue({
      scanId: 'scan1', status: 'enabled', digests: [{ hash: 'hash1', digest: { sourceExternalId: 'one' } }],
    }),
    acknowledge: vi.fn().mockResolvedValue({ ok: true }),
    chooseDirectory: vi.fn(), setPaused: vi.fn(), status: vi.fn(), disable: vi.fn(),
  };
  const post = vi.fn().mockResolvedValue({ factCount: 1, affectedDates: [] });
  const get = vi.fn().mockResolvedValue({ generation: 20 });
  const start = () => startDesktopSync({ get, bridge, target, post, userId: 1, token: 'alice-token' });
  return { start, target, bridge, get, post, unsubscribe };
}

describe('desktop sync lifetime', () => {
  it('stops an activation that completes after logout without binding listeners or scanning', async () => {
    const { start, bridge } = setup();
    let resolve!: (ticket: string) => void;
    bridge.activate.mockImplementation(() => new Promise((done) => { resolve = done; }));
    const stop = start();
    await vi.waitFor(() => expect(bridge.activate).toHaveBeenCalledOnce());
    stop();
    resolve('late-ticket');
    await vi.waitFor(() => expect(bridge.stop).toHaveBeenCalledWith('late-ticket'));
    expect(bridge.scan).not.toHaveBeenCalled();
    expect(bridge.onSyncRequested).not.toHaveBeenCalled();
    expect(syncTicket.value).toBeNull();
  });

  it('cancels in-flight uploads and discards queued events when the account changes', async () => {
    const { start, target, bridge, post, unsubscribe } = setup();
    let resolve!: (value: unknown) => void;
    post.mockImplementation(() => new Promise((done) => { resolve = done; }));
    const stop = start();
    await vi.waitFor(() => expect(post).toHaveBeenCalledOnce());
    const signal = post.mock.calls[0][2] as AbortSignal;
    target.dispatchEvent(new Event('chatgpt-activity:check-now'));
    stop();
    expect(signal.aborted).toBe(true);
    expect(bridge.stop).toHaveBeenCalledWith('alice-ticket');
    expect(unsubscribe).toHaveBeenCalledOnce();
    target.dispatchEvent(new Event('chatgpt-activity:check-now'));
    resolve({ factCount: 1, affectedDates: [] });
    await new Promise((done) => setTimeout(done, 0));
    expect(bridge.acknowledge).not.toHaveBeenCalled();
    expect(bridge.scan).toHaveBeenCalledOnce();
    expect(post).toHaveBeenCalledOnce();
    expect(syncTicket.value).toBeNull();
  });

  it('publishes progress only after confirming a checkpoint on the same library scan', async () => {
    const { start, target, bridge, post } = setup();
    const synced = vi.fn();
    target.addEventListener('chatgpt-activity:synced', synced);
    const stop = start();
    try {
      await vi.waitFor(() => expect(synced).toHaveBeenCalledOnce());
      expect(bridge.scan).toHaveBeenCalledWith('alice-ticket', 'all');
      expect(bridge.acknowledge).toHaveBeenCalledWith(
        'alice-ticket', expect.any(Array), expect.any(Object), { scanId: 'scan1', bootstrapComplete: false },
      );
      expect(post.mock.calls.map((call) => call[0])).toEqual([
        '/chatgpt-activity/connection', '/activity/sources/chatgpt-digest', '/chatgpt-activity/connection',
        '/chatgpt-activity/reconcile', '/chatgpt-activity/connection',
      ]);
    } finally {
      stop();
    }
  });
});

it('does not announce a successful zero sync for unreadable directories and can retry in place', async () => {
  const { syncState } = await import('./desktopSync');
  const { start, target, bridge, post } = setup();
  bridge.scan.mockResolvedValueOnce({ status: 'unavailable', checked: 0, changed: 0, skipped: 0, digests: [] });
  const synced = vi.fn();
  target.addEventListener('chatgpt-activity:synced', synced);
  const stop = start();
  try {
    await vi.waitFor(() => expect(bridge.scan).toHaveBeenCalledOnce());
    expect(synced).not.toHaveBeenCalled();
    expect(syncState.value).toBe('unavailable');
    expect(post.mock.calls.at(-1)?.[1]).toEqual({ syncState: 'unavailable', generation: 21, sequence: 1 });
    expect(bridge.acknowledge).not.toHaveBeenCalled();
    target.dispatchEvent(new Event('chatgpt-activity:check-now'));
    await vi.waitFor(() => expect(synced).toHaveBeenCalledOnce());
    expect(syncState.value).toBe('complete');
  } finally {
    stop();
  }
  expect(syncState.value).toBeUndefined();
});

it('exposes partial success after confirming readable conversations with other files unavailable', async () => {
  const { syncState } = await import('./desktopSync');
  const { start, bridge, post } = setup();
  bridge.scan.mockResolvedValueOnce({
    status: 'unavailable', checked: 1, changed: 1, skipped: 0, bootstrap: true,
    digests: [{ hash: 'test', digest: { sourceExternalId: 'valid' } }],
  });
  const stop = start();
  try {
    await vi.waitFor(() => expect(bridge.acknowledge).toHaveBeenCalledTimes(2));
    expect(syncState.value).toBe('partial');
    expect(post.mock.calls.at(-1)?.[1]).toMatchObject({ syncState: 'partial', processed: 1 });
  } finally {
    stop();
  }
});

it('surfaces a failed progress write while keeping the successful local checkpoint', async () => {
  const { syncState } = await import('./desktopSync');
  const { start, bridge, post } = setup();
  post.mockImplementation(async path => {
    if (path === '/chatgpt-activity/connection') throw new Error('offline');
    return { factCount: 1 };
  });
  const stop = start();
  try {
    await vi.waitFor(() => expect(bridge.acknowledge).toHaveBeenCalled());
    expect(syncState.value).toBe('partial');
  } finally {
    stop();
  }
});

it('reports a failed archive as partial, including counters, without disclosing paths or declaring bootstrap complete', async () => {
  const { syncProgress, syncState } = await import('./desktopSync');
  const { start, bridge, post } = setup();
  bridge.scan.mockResolvedValueOnce({ scanId: 'one', status: 'enabled', checked: 1, changed: 0, skipped: 1,
    issues: ['missing_conversation_id', '/path/to/private.json'], bootstrap: true, digests: [] });
  const stop = start();
  try {
    await vi.waitFor(() => expect(syncState.value).toBe('partial'));
    expect(syncProgress.value).toMatchObject({ checked: 1, skipped: 1, issues: ['missing_conversation_id', 'invalid_archive'] });
    expect(post.mock.calls.at(-1)?.[1]).toMatchObject({
      generation: 21, sequence: 1, syncState: 'partial', checked: 1, skipped: 1, bootstrapComplete: false,
      issues: ['missing_conversation_id', 'invalid_archive'],
    });
    expect(JSON.stringify(post.mock.calls)).not.toContain('/path/');
    expect(bridge.acknowledge.mock.calls.at(-1)?.[3]).toMatchObject({ bootstrapComplete: false });
  } finally { stop(); }
});

it('keeps in-flight reports in the retired generation and resumes with a new sequence', async () => {
  const { reportDesktopControl, syncState } = await import('./desktopSync');
  const { start, post, target } = setup();
  let release!: () => void;
  post.mockImplementation(async (path) => {
    if (path.endsWith('/reconcile') && !release) return new Promise<void>(resolve => { release = resolve; });
    return {};
  });
  const stop = start();
  try {
    await vi.waitFor(() => expect(release).toBeDefined());
    target.dispatchEvent(new Event('chatgpt-activity:pause'));
    syncState.value = 'paused';
    await reportDesktopControl('alice-ticket', 'paused');
    release();
    target.dispatchEvent(new Event('chatgpt-activity:check-now'));
    await vi.waitFor(() => expect(syncState.value).toBe('complete'));
    expect(post.mock.calls.filter(([path]) => path.endsWith('/connection')).map(([, body]) =>
      [body.syncState, body.generation, body.sequence])).toEqual([
      ['enabled', 21, undefined], ['processing', 21, 1], ['paused', 22, undefined],
      ['enabled', 23, undefined], ['processing', 23, 1], ['complete', 23, 2],
    ]);
  } finally { stop(); }
});
