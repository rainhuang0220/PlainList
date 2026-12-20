const assert = require('node:assert/strict');
const test = require('node:test');
const { createChatgptSyncSignalCoordinator, millisecondsUntilNextLocalMidnight } = require('./chatgpt-sync-scheduler.cjs');

test('calculates the next local midnight from the current calendar date', () => {
  const now = new Date(2026, 8, 1, 23, 59, 30);
  assert.equal(millisecondsUntilNextLocalMidnight(now), 30_000);
});

test('coalesces filesystem noise but forwards startup, wake, and midnight through one notifier', () => {
  const notifications = [];
  const timers = [];
  const coordinator = createChatgptSyncSignalCoordinator({
    notify: (reason) => notifications.push(reason),
    now: () => new Date(2026, 8, 1, 23, 59, 30),
    debounceMilliseconds: 30_000,
    setTimer: (callback, milliseconds) => { timers.push({ callback, milliseconds }); return timers.length; },
    clearTimer: () => {},
  });

  coordinator.request('startup');
  coordinator.request('wake');
  coordinator.markDirty();
  coordinator.markDirty();
  assert.deepEqual(notifications, ['startup', 'wake']);
  assert.equal(timers.filter((timer) => timer.milliseconds === 30_000).length, 3); // midnight + two debounce registrations

  timers.at(-1).callback();
  assert.deepEqual(notifications, ['startup', 'wake', 'archive-change']);
  timers[0].callback();
  assert.deepEqual(notifications, ['startup', 'wake', 'archive-change', 'midnight']);
  coordinator.stop();
});

test('reattaches after unavailable folders and asynchronous errors, and cancels retries on stop', () => {
  const { watchArchiveDirectory } = require('./chatgpt-sync-scheduler.cjs');
  const { EventEmitter } = require('node:events');
  const notices = [];
  const opened = [];
  const timers = new Set();
  let available = false;
  const watch = watchArchiveDirectory({
    markDirty() { notices.push('dirty'); }, request(reason) { notices.push(reason); }, stop() {},
  }, () => {
    if (!available) throw new Error('folder missing');
    const handle = Object.assign(new EventEmitter(), { close() { this.closed = true; } });
    opened.push(handle);
    return handle;
  }, callback => { timers.add(callback); return callback; }, timer => timers.delete(timer));
  const retry = () => { const [callback] = timers; timers.delete(callback); callback(); };
  retry();
  assert.equal(timers.size, 1);
  available = true;
  retry();
  assert.equal(opened.length, 1);
  assert.equal(notices.at(-1), 'archive-restored');
  opened[0].emit('error', new Error('access lost'));
  assert.equal(opened[0].closed, true);
  watch.wake();
  assert.equal(opened.length, 2);
  assert.equal(timers.size, 0);
  opened[1].emit('error', new Error('access lost'));
  watch.stop();
  assert.equal(timers.size, 0);
});
