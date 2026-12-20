import { createApp } from './app';
import { env } from './config/env';
import { pool } from './db/pool';
import { createActivityIntelligenceScheduler } from './modules/activity-knowledge/scheduler';
import { createWeeklyReviewSnapshotScheduler } from './modules/reviews/weeklyReviewSnapshot';

export function startServer() {
  const server = createApp().listen(env.PORT, () => {
    console.log(`PlainList API listening on http://localhost:${env.PORT}`);
  });
  const jobs = env.BACKGROUND_JOBS_ENABLED
    ? [createWeeklyReviewSnapshotScheduler(), createActivityIntelligenceScheduler()]
    : [];

  let closing: Promise<void> | undefined;
  return () => closing ??= (async () => {
    for (const stop of jobs) stop();
    await new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    }).finally(() => pool.end());
  })();
}

// Process-level handlers belong exclusively to the executable entry point.
if (require.main === module) {
  const stop = startServer();
  const shutdown = () => {
    void stop().catch(error => {
      console.error('[shutdown]', error);
      process.exitCode = 1;
    });
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}
