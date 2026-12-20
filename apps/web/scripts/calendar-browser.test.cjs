const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('./p1-browser-fixture.cjs');

const today = '2026-12-20';
const habit = { id: 1, type: 'habit', name: '晨读'.repeat(12), time: '09:00', visibleFrom: today, sortOrder: 1 };
const task = { id: 2, type: 'todo', name: '整理', time: '10:00', scheduledDate: '2026-12-19', sortOrder: 2 };
function data(writes) {
  return (name, request) => {
    if (name === '/plans') return { json: [habit, task] };
    if (name === '/checks' && request.method() === 'PUT') {
      const check = request.postDataJSON();
      writes.push(check);
      return { json: check };
    }
  };
}

async function visit(p, section) {
  await p.locator('.app-nav a[href="#' + section + '"]').click();
  await p.locator('#' + section).waitFor();
}

test('320px month opens at today, keeps dates separate from check-ins and swaps layouts on resize', async t => {
  const writes = [];
  const p = await setup(t, data(writes), { width: 320 });
  await visit(p, 's4');
  await p.locator('.s3-nav').waitFor();
  assert.equal(await p.locator('#s4 .tracker-table').count(), 0);
  const todayButton = p.locator('#s4 button[aria-current=date]');
  await todayButton.waitFor();
  const box = await todayButton.boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= 320 && box.width >= 44 && box.height >= 44);
  const byDate = day => p.locator('#s4 .tracker-day-picker button[data-date="2026-12-' + day + '"]');
  await byDate(19).tap();
  const target = p.locator('#s4 .tracker-day-check');
  assert.equal(await target.count(), 1);
  assert.match(await target.getAttribute('aria-label'), /整理.*2026-12-19/);
  assert.ok((await target.boundingBox()).width >= 44 && (await target.boundingBox()).height >= 44);
  assert.deepEqual(writes, []);
  await Promise.all([p.waitForResponse(r => r.url().endsWith('/checks') && r.request().method() === 'PUT'), target.tap()]);
  assert.equal(writes[0].date, '2026-12-19');
  await byDate(21).tap();
  assert.equal(await p.locator('#s4 .tracker-day-check:enabled').count(), 0);
  await byDate(19).tap();
  await p.setViewportSize({ width: 1366, height: 768 });
  await p.locator('#s4 .tracker-table').waitFor();
  assert.equal(await p.locator('#s4 .tracker-day-picker').count(), 0);
  assert.equal(await p.locator('#s4 .th-selected-day .col-day-num').textContent(), '19');
  await p.locator('#s4 .th-today-day button').press('Enter');
  assert.equal(await p.locator('#s4 .th-selected-day .col-day-num').textContent(), '20');
});

test('412px year calendar has visible dates, accessible task actions and a keyboard-safe duration editor', async t => {
  const writes = [];
  const p = await setup(t, data(writes), { width: 412 });
  await visit(p, 's5');
  const todayCell = p.locator('#s5 .cal-mobile-month .today');
  await todayCell.waitFor();
  assert.equal(await p.locator('#s5 .cal-grid-desktop').count(), 0);
  assert.equal((await todayCell.textContent()).trim(), '20');
  assert.equal(await todayCell.getAttribute('aria-current'), 'date');
  await p.locator('.cal-mobile-month').evaluate(target => {
    for (const [type, x] of [['touchstart', 70], ['touchend', 210]]) {
      const point = new Touch({ target, identifier: 1, clientX: x, clientY: 200 });
      target.dispatchEvent(new TouchEvent(type, { changedTouches: [point], touches: type === 'touchstart' ? [point] : [] }));
    }
  });
  assert.equal(await p.locator('.cal-mobile-slider').inputValue(), '10');
  await p.locator('.cal-mobile-slider').press('ArrowRight');
  await todayCell.tap();
  const more = p.locator('.day-popover-more');
  await more.press('Enter');
  await p.locator('.day-task-menu-item').last().click();
  const field = p.locator('.day-task-menu-input');
  await field.waitFor();
  await p.setViewportSize({ width: 320, height: 302 });
  assert.match(await p.locator('.day-task-menu').innerText(), /标记.*完成/);
  const rect = await field.boundingBox();
  assert.ok(rect.y >= 0 && rect.y + rect.height <= 302);
  await field.fill('1.5');
  await field.press('Enter');
  await p.locator('.day-task-menu [role=alert]').waitFor();
  assert.deepEqual(writes, []);
  await field.fill('150');
  await field.press('Enter');
  await p.locator('.day-task-menu').waitFor({ state: 'detached' });
  assert.equal(writes[0].actualMinutes, 150);
  assert.equal(writes[0].done, true);
  await p.setViewportSize({ width: 412, height: 844 });
  await more.tap();
  await p.keyboard.press('Escape');
  await p.locator('.day-task-menu').waitFor({ state: 'detached' });
  assert.equal(await p.locator('.day-popover').count(), 1);
  await p.keyboard.press('Escape');
  await p.locator('.day-popover').waitFor({ state: 'detached' });
});

test('year index distinguishes offline, empty and filtered states and only opens bodies on demand', async t => {
  const reads = [];
  const requests = [];
  let failIndex = true;
  let failBody = true;
  const p = await setup(t, (name, req) => {
    if (name === '/reviews/index') {
      assert.equal(req.method(), 'POST');
      const { from, to, query } = req.postDataJSON();
      requests.push({ from, to, query });
      if (failIndex) return { status: 503, json: { error: 'offline' } };
      if (from.startsWith('2025')) return { json: [] };
      return { json: [
        { dateKey: '2026-02-05', preview: 'First page', version: 1, matches: !query || query === 'Hidden phrase' },
        { dateKey: '2026-07-02', preview: 'Summer', version: 2, matches: !query },
      ] };
    }
    if (name === '/reviews') {
      const params = new URL(req.url()).searchParams;
      const from = params.get('from'), to = params.get('to');
      reads.push([from, to]);
      if (from === '2026-02-05') {
        if (failBody) return { status: 503, json: { error: 'offline' } };
        return { json: { entries: { [from]: { content: 'First page\nHidden phrase', version: 1 } } } };
      }
    }
  }, { width: 360 });
  await visit(p, 's5');
  const pane = p.locator('.year-journal-section');
  await pane.locator('.journal-load-error button').waitFor();
  failIndex = false;
  await pane.locator('.journal-load-error button').tap();
  await p.getByText('First page', { exact: true }).waitFor();
  assert.ok(!reads.some(([from]) => from === '2026-01-01' || from === '2026-02-05'));
  await pane.locator('.year-journal-search').fill('Hidden phrase');
  await p.waitForFunction(() => document.querySelectorAll('.year-journal-card').length === 1);
  assert.equal(requests.at(-1).query, 'Hidden phrase');
  assert.match(await pane.locator('.journal-filter-status').textContent(), /1/);
  await pane.locator('.year-journal-card-head').tap();
  await pane.locator('.journal-body-error button').waitFor();
  failBody = false;
  await pane.locator('.journal-body-error button').tap();
  await pane.getByText(/First page\s+Hidden phrase/).waitFor();
  assert.deepEqual(reads.filter(([from]) => from === '2026-02-05'), Array(2).fill(['2026-02-05', '2026-02-05']));
  await pane.locator('.year-journal-month-select').selectOption('7');
  await pane.locator('.year-journal-empty[data-empty=filtered]').waitFor();
  await p.locator('.year-nav button').first().tap();
  await pane.locator('.year-journal-empty[data-empty=year]').waitFor();
  assert.equal(await pane.locator('.year-journal-month-select').inputValue(), '7');
  assert.equal(await pane.locator('.year-journal-search').inputValue(), 'Hidden phrase');
  await p.locator('.year-nav button').last().tap();
  await pane.locator('.journal-reset').tap();
  await p.waitForFunction(() => document.querySelectorAll('.year-journal-card').length === 2);
  assert.equal(await pane.locator('.year-journal-month-select').inputValue(), 'all');
  assert.equal(await pane.locator('.year-journal-search').inputValue(), '');
});

test('Android day review exposes all modes, handles missing WebGL and lets Back dismiss one layer at a time', async t => {
  const p = await setup(t, data([]), { width: 320, android: true });
  await visit(p, 's5');
  await p.locator('.cal-mobile-month .today').tap();
  await p.locator('.day-popover-expand').tap();
  const tabs = p.locator('.day-review-tab');
  await tabs.last().waitFor();
  assert.equal(await tabs.count(), 7);
  for (const button of await tabs.all()) {
    const rect = await button.boundingBox();
    assert.ok(rect.x >= 0 && rect.x + rect.width <= 320 && rect.height >= 44);
  }
  await tabs.nth(2).tap();
  await p.locator('.task-puzzle-board').waitFor();
  assert.match(await p.locator('.review-task-list').textContent(), /晨读/);
  await p.evaluate(() => {
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function(type, ...args) {
      return type.includes('webgl') ? null : getContext.call(this, type, ...args);
    };
  });
  for (const i of [5, 6]) {
    await tabs.nth(i).tap();
    await p.locator('.review-fallback button').tap();
    assert.equal(await p.locator('.task-art-card').count(), 1);
  }
  await p.evaluate(() => window.fire('backButton'));
  await p.locator('.day-review').waitFor({ state: 'hidden' });
  assert.ok(await p.locator('.day-popover').isVisible());
  await p.keyboard.press('Escape');
  await p.locator('.day-popover').waitFor({ state: 'hidden' });
});

test('galaxy month picker and terrain round trip work from the keyboard when WebGL is available', async t => {
  const p = await setup(t, data([]), { width: 360 });
  if (!await p.evaluate(() => !!document.createElement('canvas').getContext('webgl2'))) {
    t.skip('The browser has no WebGL2 context');
    return;
  }
  await visit(p, 's5');
  await p.locator('.cal-mobile-month .today').tap();
  await p.locator('.day-popover-expand').tap();
  await p.locator('.day-review-tab').last().tap();
  const picker = p.locator('.galaxy-month');
  await picker.waitFor({ timeout: 15000 });
  // Native select type-ahead also works on macOS, where arrows open the OS picker.
  await picker.press('d');
  await p.locator('.planet-info-panel.visible').waitFor();
  assert.match(await p.locator('.planet-info-panel').textContent(), /December/);
  await p.locator('.planet-action-btn').press('Enter');
  await p.locator('.terrain-canvas').waitFor();
  assert.equal(await p.locator('.galaxy-canvas').isVisible(), false);
  await p.keyboard.press('Escape');
  await picker.waitFor();
  await picker.selectOption('10');
  assert.match(await p.locator('.planet-info-panel').textContent(), /November/);
  await p.keyboard.press('Escape');
  await p.locator('.day-review').waitFor({ state: 'hidden' });
  assert.ok(await p.locator('.day-popover').isVisible());
});
