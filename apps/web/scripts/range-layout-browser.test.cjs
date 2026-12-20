const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('./p1-browser-fixture.cjs');

const today = '2026-12-20';
const habit = { id: 1, name: '阅读', type: 'habit', time: '09:00', sortOrder: 1, visibleFrom: '2026-01-01' };
const task = { id: 2, name: '讨论', type: 'todo', time: '10:00', sortOrder: 2, scheduledDate: today };
const android = { width: 360, android: true };

async function visit(p, id) {
  await p.locator('.app-nav a[href="#' + id + '"]').click();
  await p.locator('#' + id + ':not([data-placeholder])').waitFor();
}

test('F03 cold and stale failures keep October and its open date card safe until a retry succeeds', async t => {
  let fail = true;
  const writes = [];
  const p = await setup(t, (path, request) => {
    if (path === '/plans') return { json: [habit] };
    if (path !== '/checks') return;
    if (request.method() === 'PUT') {
      writes.push(request.postDataJSON());
      return { json: writes.at(-1) };
    }
    const from = new URL(request.url()).searchParams.get('from');
    if (from > '2026-10-31') return { json: {} };
    if (fail) return { status: 503, json: { error: 'offline' } };
    return { json: { 1: { '2026-10-31': { done: true, actualMinutes: 15 } } } };
  }, android);
  await p.emulateMedia({ reducedMotion: 'reduce' });
  await visit(p, 's4');
  const back = p.locator('#s4 .s3-nav button').first();
  await back.click();
  await back.click();
  const retry = p.locator('#s4 .checks-notice button');
  await retry.waitFor();
  assert.equal(await p.locator('#s4 .tsumm-val, #s4 .tracker-day-check:enabled').count(), 0);
  await visit(p, 's5');
  await p.locator('#s5 .checks-notice button').waitFor();
  const slider = p.locator('#s5 .cal-mobile-slider');
  await slider.press('ArrowLeft');
  await slider.press('ArrowLeft');
  await p.locator('#s5 .cal-mobile-month .clickable').last().click();
  await p.locator('.day-popover .checks-notice button').waitFor();
  assert.equal(await p.locator('.day-popover-meta, .day-popover-more:enabled, .day-popover-add:enabled').count(), 0);
  assert.equal(writes.length, 0);
  fail = false;
  await p.locator('.day-popover .checks-notice button').click();
  await p.locator('.day-popover-more:enabled').waitFor();
  assert.match(await p.locator('.day-popover-meta').textContent(), /1\s*\/\s*1/);
  await p.keyboard.press('Escape');
  await visit(p, 's4');
  await p.locator('#s4 .tracker-day-check:enabled').waitFor();
  assert.equal(await p.locator('#s4 .tsumm-val').nth(1).textContent(), '1/31');
  fail = true;
  await p.locator('#s4 .s3-nav button').nth(1).click();
  await back.click();
  await retry.waitFor();
  assert.match(await p.locator('#s4 .checks-notice').textContent(), /2026/);
  assert.equal(await p.locator('#s4 .tracker-day-check:enabled').count(), 0);
  assert.equal(await p.locator('#s4 .tsumm-val').nth(1).textContent(), '1/31');
  assert.equal(writes.length, 0);
});

test('F05 delayed AI result keeps the manual addition and F20 preserves the original type', async t => {
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const existing = { ...habit, checkedDays: 3 };
  const p = await setup(t, async (path, request) => {
    if (path === '/plans' && request.method() === 'POST') return { json: { ...request.postDataJSON(), id: 3, sortOrder: 3 } };
    if (path === '/plans') return { json: [existing] };
    if (path === '/ai-intake') return { json: { items: [task], source: 'ai', discarded: [] } };
    if (path === '/plans/batch') {
      await pending;
      return { json: [existing, task] };
    }
  }, android);
  await p.emulateMedia({ reducedMotion: 'reduce' });
  await visit(p, 's2');
  await p.locator('.ai-intake-trigger').tap();
  await p.locator('.ai-intake-input').fill(task.name);
  await p.locator('.ai-intake-submit').tap();
  await Promise.all([
    p.waitForRequest(req => req.url().endsWith('/plans/batch')),
    p.locator('.ai-intake-commit').tap(),
  ]);
  await p.evaluate(() => window.fire('backButton'));
  await p.locator('.ai-intake-panel').waitFor({ state: 'detached' });
  await p.locator('.today-add').tap();
  await p.locator('#today-add-form .apf-input').first().fill('手动新增');
  await p.locator('#today-add-form .apf-save').tap();
  const manual = p.locator('#s2 .plan-name').filter({ hasText: '手动新增' });
  await manual.waitFor();
  release();
  await p.locator('#s2 .plan-name').filter({ hasText: task.name }).waitFor();
  assert.equal(await manual.count(), 1);
  const row = p.locator('#s2 .plan-item').filter({ hasText: existing.name });
  await row.locator('.plan-more').tap();
  await row.locator('.plan-actions button').first().tap();
  assert.equal(await p.locator('.plan-edit-form .apf-type-btn').last().isDisabled(), true);
  assert.match(await p.locator('.plan-edit-form [role=status]').innerText(), /历史统计/);
});

async function profile(t, viaYear) {
  const plans = Array.from({ length: 180 }, (_, index) => ({
    ...(index < 90 ? habit : task), id: index + 1, name: '计划' + index, sortOrder: index,
  }));
  const p = await setup(t, (path, request) => {
    if (path === '/plans') return { json: plans };
    if (path === '/checks' && request.method() === 'PUT') return { json: request.postDataJSON() };
  }, android);
  await p.emulateMedia({ reducedMotion: 'reduce' });
  if (viaYear) {
    await visit(p, 's5');
    await p.waitForFunction(() => document.querySelectorAll('#s5 .hm-cell').length === 4770);
    await visit(p, 's2');
  }
  await visit(p, 's4');
  const buttons = p.locator('#s4 .tracker-day-check');
  await buttons.first().scrollIntoViewIfNeeded();
  await p.waitForFunction(() => !document.querySelector('#s5 .hm-cell'));
  const session = await p.context().newCDPSession(p);
  await p.evaluate(() => {
    window.profile = { frames: [], longTasks: [] };
    window.observer = new PerformanceObserver(list => {
      for (const entry of list.getEntries()) window.profile.longTasks.push(entry.duration);
    });
    window.observer.observe({ entryTypes: ['longtask'] });
    document.querySelector('#s4').addEventListener('click', e => {
      if (!e.target.closest('.tracker-day-check')) return;
      const start = performance.now();
      requestAnimationFrame(() => window.profile.frames.push(performance.now() - start));
    }, true);
  });
  for (let i = 0; i < 3; i++) {
    await Promise.all([
      p.waitForResponse(r => r.url().endsWith('/checks') && r.request().method() === 'PUT'),
      buttons.nth(i).tap(),
    ]);
    await p.waitForFunction(index => window.profile.frames.length > index, i);
    await p.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  }
  const result = await p.evaluate(() => {
    window.observer.disconnect();
    return { ...window.profile, nodes: document.querySelectorAll('*').length, cells: document.querySelectorAll('.hm-cell').length };
  });
  const heap = await session.send('Runtime.getHeapUsage');
  await session.detach();
  t.diagnostic(JSON.stringify({ viaYear, ...result, heapBytes: heap.usedSize }));
  assert.equal(result.cells, 0);
  assert.equal(result.frames.length, 3);
  assert.equal(await p.locator('#s4 .tracker-day-check[aria-pressed=true]').count(), 3);
}

// Timing varies on a busy machine. The structural regression (4,770 mounted
// cells) is deterministic. PLAINLIST_PROFILE_ROUNDS=3 repeats the audit size.
for (let round = 1; round <= Number(process.env.PLAINLIST_PROFILE_ROUNDS || 1); round++) {
  for (const viaYear of [false, true]) {
    test('F10 month checks, via year = ' + viaYear + ', round ' + round, t => profile(t, viaYear));
  }
}

test('F14 compact month groups fit their content across small screens and split windows', async t => {
  const plans = [
    { ...habit, visibleFrom: today }, task,
    ...[3, 4, 5].map(id => ({ ...task, id, scheduledDate: '2026-12-19', name: '长任务名称'.repeat(9) + id })),
  ];
  const p = await setup(t, path => path === '/plans' ? { json: plans } : undefined, android);
  await p.emulateMedia({ reducedMotion: 'reduce' });
  await visit(p, 's4');
  const groups = p.locator('#s4 .tracker-day-group');
  await groups.last().waitFor();
  for (const [width, height] of [[320, 844], [360, 844], [412, 844], [590, 362]]) {
    await p.setViewportSize({ width, height });
    const select = date => p.locator('#s4 .tracker-day-picker [data-date="2026-12-' + date + '"]').click();
    await select(20);
    const rows = p.locator('#s4 .tracker-day-row');
    assert.equal(await rows.count(), 2);
    const top = await rows.first().boundingBox(), bottom = await rows.last().boundingBox();
    assert.ok(bottom.y - (top.y + top.height) < 80, JSON.stringify({ width, height, top, bottom }));
    assert.ok((await groups.last().boundingBox()).height < 160);
    if (width === 360) t.diagnostic(JSON.stringify({
      width, rowDistance: bottom.y - top.y, sectionHeight: (await p.locator('#s4').boundingBox()).height,
    }));
    await select(18);
    assert.equal(await groups.locator('p').count(), 2);
    assert.ok((await groups.first().boundingBox()).height < 100);
    await select(19);
    assert.equal(await rows.count(), 3);
    const enlarged = await p.addStyleTag({ content: '.tracker-day-group * { font-size: 22px !important }' });
    assert.ok(await rows.evaluateAll(list => list.every(row => row.scrollWidth <= row.clientWidth + 1)));
    await enlarged.evaluate(node => node.remove());
  }
});

test('F15 the final week stays reachable with a frozen label and visible navigation on overflow', async t => {
  const p = await setup(t, path => path === '/plans' ? { json: [habit] } : undefined, android);
  await p.emulateMedia({ reducedMotion: 'reduce' });
  await visit(p, 's5');
  const viewport = p.locator('#s5 .heatmap-scroll');
  const jump = p.locator('#s5 .heatmap-toolbar button');
  const label = viewport.locator('.heatmap-row-label');
  const last = viewport.locator('.hm-cell').last();
  await last.waitFor();
  assert.match(await last.getAttribute('title'), /2026-12-31/);
  for (const width of [519, 520, 521, 590, 720]) {
    await p.setViewportSize({ width, height: 844 });
    await jump.waitFor();
    const before = await label.boundingBox();
    await jump.click();
    const after = await label.boundingBox(), rect = await viewport.boundingBox(), cell = await last.boundingBox();
    assert.ok(Math.abs(before.x - after.x) < 1);
    assert.ok(cell.x + cell.width <= rect.x + rect.width + 1 && rect.x + rect.width <= width, JSON.stringify({ width, rect, cell }));
    assert.ok(cell.x > after.x + after.width);
    await viewport.press('Home');
    await p.waitForFunction(() => document.querySelector('.heatmap-scroll').scrollLeft === 0);
  }
  await p.setViewportSize({ width: 840, height: 844 });
  await jump.waitFor({ state: 'detached' });
  await p.addStyleTag({ content: 'html { font-size: 26px !important }' });
  await jump.waitFor();
  await viewport.press('End');
  await p.waitForFunction(() => {
    const el = document.querySelector('.heatmap-scroll');
    return el.scrollLeft > 0 && el.scrollWidth - el.clientWidth - el.scrollLeft < 1;
  });
  const offset = await viewport.evaluate(el => el.scrollLeft);
  await visit(p, 's2');
  await last.waitFor({ state: 'detached' });
  await visit(p, 's5');
  await last.waitFor();
  assert.equal(await viewport.evaluate(el => el.scrollLeft), offset);
});
