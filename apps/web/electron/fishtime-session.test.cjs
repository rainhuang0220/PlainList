const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createFishSession } = require('./fishtime-session.cjs');
const { createUsageStore, createSampler } = require('./fishtime-local.cjs');

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'plainlist-fish-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

test('only explicit authenticated start samples, switching stops it, clear only affects that account', async t => {
  const root = await fixture(t);
  const calls = [];
  const fish = createFishSession({ root, start: async ({ userDataPath }) => {
    await fs.mkdir(userDataPath, { recursive: true });
    return { pause: () => calls.push('pause'), resume: () => calls.push('resume'), stop: async () => calls.push('stop') };
  } });
  const command = action => fish.control(1, 'A', action);
  await assert.rejects(command('start'));
  fish.authenticate({ userId: 1, token: 'A' });
  await assert.rejects(fish.control(2, 'A', 'start'));
  assert.equal(await command('status'), 'off');
  assert.deepEqual(calls, []);
  assert.equal(await command('start'), 'running');
  assert.equal(await command('pause'), 'paused');
  assert.equal(await command('resume'), 'running');
  fish.authenticate({ userId: 2, token: 'B' });
  await fish.idle();
  await assert.rejects(command('resume'));
  assert.equal(calls.filter(x => x === 'resume').length, 2);
  assert.equal(calls.at(-1), 'stop');
  await fish.control(2, 'B', 'start');
  await fish.control(2, 'B', 'clear');
  assert.deepEqual(await fs.readdir(root), ['1']);
});

test('a delayed start cannot sample after logout', async t => {
  let release;
  const gate = new Promise(r => { release = r; });
  let started;
  const ready = new Promise(r => { started = r; });
  const fish = createFishSession({ root: await fixture(t), start: async () => {
    started();
    await gate;
    return { resume: () => assert.fail('stale start'), stop: async () => {} };
  } });
  fish.authenticate({ userId: 1, token: 'A' });
  const pending = fish.control(1, 'A', 'start');
  await ready;
  fish.authenticate(null);
  release();
  await assert.rejects(pending);
  await fish.idle();
});

test('sampling is single flight and discards in-flight samples on pause', async () => {
  const taken = [];
  let end, count = 0;
  const sample = createSampler(() => new Promise(r => { count++; end = r; }), name => taken.push(name));
  await sample.tick();
  assert.equal(count, 0);
  sample.resume();
  const p = sample.tick();
  await sample.tick();
  sample.pause();
  end('Editor');
  await p;
  assert.equal(count, 1);
  assert.deepEqual(taken, []);
});

test('day files are written independently, configuration survives restart', async t => {
  const dir = await fixture(t);
  const store = await createUsageStore(dir, ['2026-01-01', '2026-01-02']);
  store.state.days['2026-01-01'] = { Editor: 3 };
  store.dirty('2026-01-01');
  const first = store.flush();
  store.state.whitelist.push('ignored');
  store.dirty('settings');
  await Promise.all([first, store.flush()]);
  assert.deepEqual((await fs.readdir(dir)).sort(), ['2026-01-01.json', 'settings.json']);
  const { state } = await createUsageStore(dir, ['2026-01-01', '2026-01-02']);
  assert.equal(state.days['2026-01-01'].Editor, 3);
  assert.deepEqual(state.whitelist, ['ignored']);
});

test('local mode advertises account-only features and drops unused AI credentials on upgrade', async t => {
  const { LOCAL_CAPABILITIES } = require('./fishtime-local.cjs');
  assert.deepEqual(LOCAL_CAPABILITIES, {
    mode: 'local', whitelist: 'account', limits: 'display-minutes', aiReports: false, icons: false,
  });
  const dir = await fixture(t);
  const file = path.join(dir, 'settings.json');
  const settings = { whitelist: ['Browser'], limits: { Editor: 12 } };
  await fs.writeFile(file, JSON.stringify({ ...settings, aiConfig: { api_key: 'fake-secret' } }));
  const store = await createUsageStore(dir, []);
  assert.equal(Object.hasOwn(store.state, 'aiConfig'), false);
  assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), settings);
  store.state.limits.Editor = 13;
  store.dirty('settings');
  await store.flush();
  assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), { ...settings, limits: { Editor: 13 } });
});
