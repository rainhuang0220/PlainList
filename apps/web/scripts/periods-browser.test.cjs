const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('./p1-browser-fixture.cjs');

const day = '2026-12-20';
const habit = { id: 1, type: 'habit', name: 'Read', time: '09:00', visibleFrom: day, durationMinutes: 60, sortOrder: 1 };
const checks = { 1: { [day]: { done: true, actualMinutes: 60 } } };

test('weekly retry, monthly eligibility, sync event and foreground recovery agree across sections', async t => {
  let summaries = 0;
  const p = await setup(t, name => {
    if (name === '/plans') return { json: [habit] };
    if (name === '/checks') return { json: checks };
    if (name === '/reviews/weekly-summary') {
      if (++summaries === 1) return { status: 503, json: { error: 'offline' } };
      return { json: {
        status: 'ready', weekStart: '2026-12-14', weekEnd: day, generatedAt: '2026-12-20T00:00:00Z',
        content: { narrativeMarkdown: 'Report ' + summaries, nextFocus: [] },
      } };
    }
  });
  await p.locator('a[href="#s3"]').click();
  await p.locator('.week-ai-banner button').waitFor();
  assert.equal(await p.locator('.weekly-review').count(), 0);
  await p.locator('.week-ai-banner button').click();
  await p.getByText('Report 2', { exact: true }).waitFor();
  await p.evaluate(() => window.dispatchEvent(new CustomEvent('chatgpt-activity:synced')));
  await p.getByText('Report 3', { exact: true }).waitFor();
  await p.locator('a[href="#s4"]').click();
  await p.locator('#s4 .chk-done').waitFor();
  assert.equal(await p.locator('#s4 .tr-habit-row button').count(), 1);
  assert.equal(await p.locator('#s4 .td-pct').textContent(), '100%');
  assert.equal(await p.locator('#s4 .tsumm-val').nth(1).textContent(), '1/1');
  await p.locator('a[href="#s5"]').click();
  // Smooth scrolling can briefly unmount the off-screen heatmap between
  // navigation and arrival. Wait for the calendar to enter the viewport.
  await p.waitForFunction(() => {
    const calendar = document.getElementById('s5')?.getBoundingClientRect();
    return calendar && calendar.top < innerHeight && calendar.bottom > 0 &&
      document.querySelector('a[href="#s5"].active') !== null;
  });
  await p.locator('#s5 .heatmap-cells .hm-cell').first().waitFor();
  assert.equal(await p.locator('#s5 .heatmap-cells .hm-cell').count(), 53);
  await p.clock.setFixedTime(new Date('2026-12-21T00:01:00+08:00'));
  await p.evaluate(() => window.dispatchEvent(new Event('focus')));
  await p.getByText('Report 4', { exact: true }).waitFor();
  assert.match(await p.locator('.week-range').textContent(), /21.*27/);
  assert.equal(await p.locator('#s4 .th-today-day .col-day-num').textContent(), '21');
  assert.equal(await p.locator('#s4 .tsumm-val').nth(1).textContent(), '1/2');
  assert.equal(await p.locator('#s4 .td-pct').textContent(), '50%');
  assert.match(await p.locator('#s5 .cal-grid-desktop .today').getAttribute('title'), /21/);
});

test('calendar retries just a failed check and schedules future tasks without a history request', async t => {
  const writes = [];
  const ranges = [];
  const p = await setup(t, (name, req) => {
    if (name === '/plans' && req.method() === 'POST') {
      const plan = req.postDataJSON();
      writes.push([name, plan.scheduledDate]);
      return { json: { ...plan, id: 40 + writes.length, sortOrder: writes.length } };
    }
    if (name === '/checks' && req.method() === 'PUT') {
      const check = req.postDataJSON();
      writes.push([name, check.date, check.planId]);
      if (writes.length === 2) return { status: 503, json: { error: 'offline' } };
      return { json: { done: true } };
    }
    if (name === '/checks' || name === '/reviews') {
      const params = new URL(req.url()).searchParams;
      ranges.push([params.get('from'), params.get('to')]);
    }
  });
  await p.locator('a[href="#s5"]').click();
  const days = p.locator('.cal-grid-desktop .cal-month');
  const add = p.locator('.day-popover-add-form');
  const save = add.locator('.day-popover-add-btn:not(.ghost)');
  await days.last().locator('button.cal-day').nth(18).click();
  await p.locator('.day-popover-add').click();
  assert.ok(await add.locator('input[type=checkbox]').isChecked());
  await add.locator('input').first().fill('Past item');
  await save.click();
  await add.locator('[role=alert]').waitFor();
  assert.match(await add.locator('[role=alert]').textContent(), /已创建/);
  await save.click();
  await add.waitFor({ state: 'detached' });
  assert.deepEqual(writes, [['/plans', '2026-12-19'], ['/checks', '2026-12-19', 41], ['/checks', '2026-12-19', 41]]);
  await p.keyboard.press('Escape');
  await p.locator('.year-nav .nav-btn').last().click();
  await days.first().locator('button.cal-day').first().click();
  await p.locator('.day-popover-add').click();
  assert.equal(await add.locator('input[type=checkbox]').count(), 0);
  await add.locator('input').first().fill('Next year');
  await save.click();
  await add.waitFor({ state: 'detached' });
  await p.locator('.day-popover-item').click({ button: 'right' });
  assert.equal(await p.locator('.day-task-menu').count(), 0);
  assert.equal(writes.length, 4);
  assert.deepEqual(writes[3], ['/plans', '2027-01-01']);
  assert.ok(ranges.every(([from, to]) => from <= to && from < '2027-01-01'));
  assert.equal(await p.locator('.cal-grid-desktop .scheduled').count(), 1);
});
