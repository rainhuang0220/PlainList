import { beforeEach, describe, expect, it, vi } from 'vitest';

const f = vi.hoisted(() => {
  const close = vi.fn((done: () => void) => done());
  const listen = vi.fn((_port: number, callback: () => void) => {
    callback();
    return { close };
  });
  const stopReviews = vi.fn(), stopActivity = vi.fn();
  return {
    close, listen, stopReviews, stopActivity, end: vi.fn(), startWidgets: vi.fn(),
    env: { PORT: 3999, BACKGROUND_JOBS_ENABLED: false },
    startReviews: vi.fn(() => stopReviews), startActivity: vi.fn(() => stopActivity),
  };
});

vi.mock('./app', () => ({ createApp: () => ({ listen: f.listen }) }));
vi.mock('./db/pool', () => ({ pool: { end: f.end } }));
vi.mock('./config/env', () => ({ env: f.env }));
vi.mock('./modules/plugins/widgetRunner', () => ({ startInstalledWidgets: f.startWidgets }));
vi.mock('./modules/reviews/weeklyReviewSnapshot', () => ({ createWeeklyReviewSnapshotScheduler: f.startReviews }));
vi.mock('./modules/activity-knowledge/scheduler', () => ({ createActivityIntelligenceScheduler: f.startActivity }));

describe('API lifecycle', () => {
  beforeEach(() => vi.clearAllMocks());

  it('is inert on import, including signal registration', async () => {
    // A regression must never attach a real shutdown handler to the test worker.
    const on = vi.spyOn(process, 'on').mockReturnValue(process);
    const once = vi.spyOn(process, 'once').mockReturnValue(process);
    try {
      await import('./server');
      const events = [...on.mock.calls, ...once.mock.calls].map(([event]) => event);
      expect(events).not.toContain('SIGINT');
      expect(events).not.toContain('SIGTERM');
      expect(f.listen).not.toHaveBeenCalled();
      expect(f.startWidgets).not.toHaveBeenCalled();
    } finally {
      once.mockRestore();
      on.mockRestore();
    }
  });

  it.each([false, true])('starts only enabled jobs and closes its own resources once (jobs %s)', async enabled => {
    f.env.BACKGROUND_JOBS_ENABLED = enabled;
    const { startServer } = await import('./server');
    const stop = startServer();
    expect(f.listen).toHaveBeenCalledWith(3999, expect.any(Function));
    await Promise.all([stop(), stop()]);
    for (const fn of [f.startActivity, f.startReviews, f.stopActivity, f.stopReviews]) {
      expect(fn).toHaveBeenCalledTimes(Number(enabled));
    }
    expect(f.startWidgets).not.toHaveBeenCalled();
    expect(f.close).toHaveBeenCalledTimes(1);
    expect(f.end).toHaveBeenCalledTimes(1);
  });
});
