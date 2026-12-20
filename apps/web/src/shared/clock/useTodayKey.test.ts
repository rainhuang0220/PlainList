import { expect, it, vi } from 'vitest';
import { effectScope, watch } from 'vue';
import { createLocalDayClock } from './localDayClock';
import { useTodayKey } from './useTodayKey';

it('notifies once after foreground rollover and releases the listener when the view closes', () => {
  let now = new Date(2026, 11, 31, 23, 59);
  const clock = createLocalDayClock({ now: () => now });
  const scope = effectScope();
  const changed = vi.fn();
  const key = scope.run(() => {
    const today = useTodayKey(clock);
    watch(today, changed, { flush: 'sync' });
    return today;
  })!;
  expect(key.value).toBe('2026-12-31');
  now = new Date(2027, 0, 1, 0, 1);
  clock.handleForeground();
  clock.handleForeground();
  expect(key.value).toBe('2027-01-01');
  expect(changed).toHaveBeenCalledTimes(1);
  scope.stop();
  now = new Date(2027, 0, 2);
  clock.handleForeground();
  expect(key.value).toBe('2027-01-01');
  clock.stop();
});
