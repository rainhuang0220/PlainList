const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('./p1-browser-fixture.cjs');

const day = '2026-12-20';
const tomorrow = '2026-12-21';
const habit = {
  id: 7, type: 'habit', name: '散步', description: '在公园里散步',
  time: '09:00', sortOrder: 0, visibleFrom: '2026-12-01',
};

async function advanceDay(page) {
  await page.clock.setFixedTime(new Date(tomorrow + 'T09:00:00+08:00'));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
}

test('row details are independent of keyboard checking and fast undo survives refresh', async t => {
  const writes = [];
  let stored = false;
  const p = await setup(t, async (name, req) => {
    if (name === '/plans') return { json: [habit] };
    if (name === '/checks' && req.method() === 'PUT') {
      const { done } = req.postDataJSON();
      writes.push(done);
      if (done) await new Promise(resolve => setTimeout(resolve, 450));
      stored = done;
      return { json: { done } };
    }
    if (name === '/checks') return { json: { 7: { [day]: { done: stored } } } };
  });
  await p.locator('.plan-text').click();
  await p.locator('.plan-actions').waitFor();
  assert.deepEqual(writes, []);
  const check = p.locator('.plan-check-btn');
  await check.focus();
  await p.keyboard.press('Space');
  assert.equal(await check.getAttribute('aria-pressed'), 'true');
  const finished = p.waitForResponse(r => r.request().method() === 'PUT' && r.url().endsWith('/checks') && !r.request().postDataJSON().done);
  await p.keyboard.press('Enter');
  await finished;
  assert.equal(await check.getAttribute('aria-pressed'), 'false');
  assert.deepEqual(writes, [true, false]);
  await p.reload();
  await check.waitFor();
  assert.equal(await check.getAttribute('aria-pressed'), 'false');
});

test('touch controls, reversible stop, confirmed deletion and restoration', async t => {
  let trashed = false;
  const messages = [];
  const restores = [];
  const p = await setup(t, (name, req) => {
    if (name === '/plans') return { json: [habit] };
    if (name === '/plans/7/stop') return { json: { ...habit, stoppedFrom: req.postDataJSON().day } };
    if (name === '/plans/7/impact') return { json: { ...habit, checkedDays: 5 } };
    if (name === '/plans/7' && req.method() === 'DELETE') {
      trashed = new URL(req.url()).searchParams.get('checkedDays') === '5';
      return { json: { ok: true } };
    }
    if (name === '/plans/trash') return { json: trashed ? [{ ...habit, restoreUntil: '2027-01-19T00:00:00Z' }] : [] };
    if (name === '/plans/7/restore') {
      restores.push(req.postDataJSON().source);
      trashed = false;
      return { json: habit };
    }
  }, { width: 390 });
  p.on('dialog', dialog => { messages.push(dialog.message()); return dialog.accept(); });
  await p.locator('.plan-more').tap();
  for (const selector of ['.plan-check-btn', '.plan-more', '.plan-actions button']) {
    const box = await p.locator(selector).first().boundingBox();
    assert.ok(box.width >= 44 && box.height >= 44);
    assert.ok(box.x >= 0 && box.x + box.width <= 390);
  }
  await p.getByText('从今天起停止', { exact: true }).tap();
  await p.locator('.plan-item').waitFor({ state: 'detached' });
  await p.locator('.plan-archive summary').tap();
  await p.locator('.plan-archive button').tap();
  await p.locator('.plan-more').tap();
  await p.locator('.plan-trash').tap();
  await p.locator('.plan-archive button').tap();
  await p.locator('.plan-item').waitFor();
  assert.deepEqual(restores, ['stopped', 'trash']);
  assert.match(messages.at(-1), /5.*30/);
});

test('custom duration typing, boundaries, clearing, add and edit failures', async t => {
  const added = [];
  const p = await setup(t, (name, req) => {
    if (name === '/plans' && req.method() === 'POST') {
      added.push(req.postDataJSON());
      return { json: { ...habit, ...added.at(-1) } };
    }
    if (name === '/plans/7' && req.method() === 'PATCH') return { status: 503, json: { error: 'offline' } };
  });
  await p.locator('.add-plan-btn').click();
  const form = p.locator('.add-plan-form');
  const input = form.locator('.dmf-input');
  await form.locator('.apf-input').first().fill('写作');
  assert.equal(await form.locator('.apf-time').getAttribute('placeholder'), '09:00');
  for (const duration of ['15', '150', '300', '1440', '1441']) {
    await input.fill('');
    await input.pressSequentially(duration);
    await input.blur();
    assert.equal(await input.inputValue(), duration);
    assert.equal(await input.getAttribute('aria-invalid'), String(duration === '1441'));
  }
  await form.locator('.apf-save').click();
  assert.deepEqual(added, []);
  await form.locator('.dmf-clear').click();
  assert.equal(await input.inputValue(), '');
  await input.pressSequentially('150');
  await form.locator('.apf-save').click();
  await p.locator('.plan-text').click();
  assert.equal(added[0].durationMinutes, 150);
  assert.equal(added[0].time, '09:00');
  await p.locator('.plan-actions button').first().click();
  await p.locator('.pef-name').fill('专注写作');
  await p.locator('.plan-edit-form .apf-save').click();
  await p.locator('.plan-edit-form [role="alert"]').waitFor();
  assert.equal(await p.locator('.pef-name').inputValue(), '专注写作');
});

test('late diary read, unsynced day rollover and read retry keep dates separate', async t => {
  let release;
  let offline = false;
  let stored = { content: 'old', version: 1 };
  const writes = [];
  const p = await setup(t, async (name, req) => {
    if (name === '/reviews') {
      const from = new URL(req.url()).searchParams.get('from');
      if (from === day) {
        if (!release) await new Promise(resolve => { release = resolve; });
        return { json: { entries: { [day]: stored } } };
      }
      if (from === tomorrow) {
        return offline ? false : { json: { entries: { [tomorrow]: { content: 'new day', version: 1 } } } };
      }
    }
    if (name === '/reviews/' + day) {
      const { content, version } = req.postDataJSON();
      writes.push({ content, version });
      if (offline) return false;
      if (version !== stored.version) return { status: 409, json: { error: '日记已更改' } };
      stored = { content, version: version + 1 };
      return { json: { ok: true, version: stored.version } };
    }
  });
  await p.locator('.day-secondary-tab').last().click();
  const diary = p.locator('.review-textarea');
  await diary.fill('modified');
  await p.waitForTimeout(500);
  assert.deepEqual(writes, []);
  release();
  await p.locator('.review-conflict').waitFor();
  p.once('dialog', d => d.accept());
  await p.locator('.review-use-local').click();
  await p.locator('.review-save-hint.saved').waitFor();
  await p.locator('.day-secondary-tab').first().click();
  await p.locator('.day-secondary-tab').last().click();
  assert.equal(await diary.inputValue(), 'modified');
  offline = true;
  await diary.fill('unsaved');
  await advanceDay(p);
  await p.locator('.review-load-error').waitFor();
  assert.equal(await diary.count(), 0);
  await p.locator('.review-failed summary').click();
  assert.equal(await p.locator('.review-failed pre').innerText(), 'unsaved');
  offline = false;
  await p.locator('.review-failed button').click();
  await p.locator('.review-load-error button').click();
  await diary.waitFor();
  assert.equal(await diary.inputValue(), 'new day');
  assert.equal(await p.locator('.review-save-hint.error').count(), 0);
  assert.deepEqual(writes.at(-1), { content: 'unsaved', version: 2 });
  assert.deepEqual(writes[0], { content: 'modified', version: 1 });
  assert.deepEqual(stored, { content: 'unsaved', version: 3 });
});

test('AI cancellation, inline retry with stable key, and next-day preview expiry', async t => {
  const attempts = [];
  let release;
  const p = await setup(t, async (name, req) => {
    if (name === '/ai-intake') {
      if (!release) await new Promise(resolve => { release = resolve; });
      return { json: { source: 'ai', items: [{ name: '散步', type: 'todo', time: '16:00' }], discarded: [] } };
    }
    if (name === '/plans/batch') {
      attempts.push(req.postDataJSON());
      return attempts.length === 1 ? false : { json: [habit] };
    }
  });
  await p.locator('.ai-intake-trigger').click();
  const input = p.locator('.ai-intake-input');
  await input.fill('安排散步');
  const parsing = p.waitForRequest(req => req.url().endsWith('/ai-intake'));
  await p.locator('.ai-intake-submit').click();
  await parsing;
  await p.locator('.ai-intake-cancel').click();
  release();
  assert.equal(await input.inputValue(), '安排散步');
  await p.locator('.ai-intake-submit').click();
  await p.locator('.ai-intake-card-name').fill('去公园散步');
  await p.locator('.ai-intake-commit').click();
  await p.locator('.ai-intake-status-err').waitFor();
  assert.equal(await p.locator('.ai-intake-card-name').inputValue(), '去公园散步');
  await p.locator('.ai-intake-commit').click();
  await p.locator('.ai-intake-panel').waitFor({ state: 'detached' });
  assert.equal(attempts.length, 2);
  assert.deepEqual(attempts[1], attempts[0]);
  await p.locator('.ai-intake-trigger').click();
  await input.fill('明早散步');
  await p.locator('.ai-intake-submit').click();
  await p.locator('.ai-intake-commit').waitFor();
  await input.fill('明早跑步');
  assert.equal(await p.locator('.ai-intake-commit').isDisabled(), true);
  await input.fill('明早散步');
  assert.equal(await p.locator('.ai-intake-commit').isDisabled(), false);
  await advanceDay(p);
  await p.locator('.ai-intake-status-err').waitFor();
  assert.equal(await input.inputValue(), '明早散步');
  assert.equal(await p.locator('.ai-intake-commit').count(), 0);
});
