import { describe, expect, it, vi } from 'vitest';
import { createActivityIntelligenceScheduler } from './scheduler';

describe('activity intelligence scheduler', () => {
  it('generates at startup and again after the next local midnight', async () => {
    const catchUp = vi.fn().mockResolvedValue(undefined);
    const scheduled: Array<() => void> = [];
    const stop = createActivityIntelligenceScheduler({
      catchUp,
      millisecondsUntilNextMidnight: vi.fn().mockReturnValueOnce(1_000).mockReturnValueOnce(2_000),
      setTimer: (callback) => {
        scheduled.push(callback);
        return {} as NodeJS.Timeout;
      },
      clearTimer: vi.fn(),
    });

    await Promise.resolve();
    expect(catchUp).toHaveBeenCalledTimes(1);
    scheduled[0]?.();
    await Promise.resolve();
    await Promise.resolve();
    expect(catchUp).toHaveBeenCalledTimes(2);
    stop();
  });
});

it('limits user work and still drains other users when one fails', async () => {
  const { processActivityUsers } = await import('./scheduler');
  let active = 0;
  let peak = 0;
  const done: number[] = [];
  const failed = await processActivityUsers([1, 2, 3, 4, 5], async user => {
    peak = Math.max(peak, ++active);
    await Promise.resolve();
    active--;
    if (user === 2) throw new Error('bad account');
    done.push(user);
  });
  expect(peak).toBe(2);
  expect(done.sort()).toEqual([1, 3, 4, 5]);
  expect(failed).toBe(1);
});
