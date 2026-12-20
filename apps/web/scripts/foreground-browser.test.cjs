const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('./p1-browser-fixture.cjs');

const account = { userId: 5, username: 'alpha', isAdmin: false, timeZone: 'Asia/Shanghai' };
const todo = { id: 207, type: 'todo', name: '晚间散步', scheduledDate: '2026-12-20', time: '23:00', sortOrder: 0 };
const wake = () => {
  window.fire('appStateChange', { isActive: true });
  window.fire('resume');
  window.dispatchEvent(new Event('focus'));
};

test('Android coalesces resume, reloads account and remote tasks, preserves offline state and reconciles only fresh alerts', async t => {
  let tasks = [todo], done = false, offline = false, reads = 0;
  const p = await setup(t, async name => {
    if (name === '/auth/me') return offline ? false : { json: account };
    if (name === '/plans') { reads++; return { json: tasks }; }
    if (name === '/checks') return { json: done ? { 207: { '2026-12-20': { done } } } : {} };
  }, { android: true, width: 360, timezoneId: 'Australia/Sydney', fixedTime: '2026-12-20T22:00:00+08:00' });
  await p.addInitScript(() => {
    const bridge = window.Capacitor;
    const call = bridge.nativePromise;
    window.scheduled = [];
    window.reminderReads = 0;
    window.reminderWrites = 0;
    bridge.nativePromise = async (plugin, method, args) => {
      if (plugin === 'Preferences' && method === 'get' && args.key === 'plainlist.reminders.5') return { value: 'on' };
      if (method === 'checkPermissions') return { display: 'granted' };
      if (method === 'getPending') {
        window.reminderReads++;
        // The Android bridge only round-trips custom fields in extra.
        return { notifications: window.scheduled.map(({ id, body, extra }) => ({ id, body, extra })) };
      }
      if (method === 'schedule') {
        window.reminderWrites++;
        const merged = new Map([...window.scheduled, ...args.notifications].map(item => [item.id, item]));
        window.scheduled = [...merged.values()];
      }
      if (method === 'cancel') window.scheduled = window.scheduled.filter(n => !args.notifications.some(k => n.id === k.id));
      return call(plugin, method, args);
    };
  });
  await p.reload();
  await p.waitForFunction(() => window.scheduled.some(n => n.id === 100207));
  assert.match(await p.textContent('#clock-date'), /20/);
  assert.equal(await p.textContent('#ct-hm'), '22:00');
  assert.equal(await p.evaluate(() => new Date(window.scheduled[0].schedule.at).toISOString()), '2026-12-20T15:00:00.000Z');
  const initial = reads;
  done = true;
  await p.evaluate(wake);
  await p.waitForFunction(() => window.scheduled.length === 0);
  assert.equal(reads, initial + 1);
  done = false;
  tasks = [{ ...todo, time: '22:45' }];
  await p.evaluate(wake);
  await p.waitForFunction(() => window.scheduled.some(n => new Date(n.schedule.at).getUTCMinutes() === 45));
  const previousReads = await p.evaluate(() => window.reminderReads);
  await p.clock.setFixedTime(new Date('2026-12-20T22:45:33+08:00'));
  await p.evaluate(wake);
  await p.waitForFunction(n => window.reminderReads > n, previousReads);
  assert.deepEqual(await p.evaluate(() => window.scheduled.map(n => [n.id, n.schedule.allowWhileIdle])), [[100207, true]]);
  assert.equal(await p.evaluate(() => window.reminderWrites), 2);
  offline = true;
  await p.evaluate(wake);
  await p.locator('.sync-warning').waitFor();
  assert.match(await p.textContent('.sync-warning'), /上次同步/);
  assert.equal(await p.evaluate(() => window.scheduled.length), 1);
  offline = false;
  tasks = [];
  await p.locator('.sync-warning button').click();
  await p.waitForFunction(() => window.scheduled.length === 0);
  assert.equal(await p.locator('.plan-text').count(), 0);
});

test('week download failure receives focus, retries in place and preserves the current day editor', async t => {
  const p = await setup(t, async () => undefined, { width: 360 });
  const match = '**/assets/WeekSection-*.js';
  await p.route(match, route => route.fulfill({ status: 503, body: 'offline' }));
  await p.locator('#s2 .today-add').click();
  const input = p.locator('#today-add-form input[type=text]').first();
  await input.fill('待整理的计划');
  await p.locator('a[href="#s3"]').click();
  await p.waitForFunction(() => document.activeElement?.closest('#s3.load-failure') && window.scrollY > 200);
  await p.unroute(match);
  await p.locator('#s3.load-failure button').click();
  await p.locator('#s3 .week-title').waitFor();
  await p.goBack();
  assert.equal(await input.inputValue(), '待整理的计划');
});
