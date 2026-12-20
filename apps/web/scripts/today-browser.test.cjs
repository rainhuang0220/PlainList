const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('./p1-browser-fixture.cjs');

const day = '2026-12-20';
const plan = {
  id: 21, name: '手写日记', type: 'habit', time: '09:00', visibleFrom: day, sortOrder: 0,
};

test('phone can continue to today and add from either end without sticky content blocking the list', async t => {
  const plans = Array.from({ length: 18 }, (_, index) => ({
    ...plan, id: index + 1, name: '每日阅读 ' + index,
  }));
  const p = await setup(t, name => name === '/plans' ? { json: plans } : undefined, { width: 320 });
  await p.setViewportSize({ width: 320, height: 640 });
  // Clock and Plans load independently. A placeholder is not an interactive section.
  await p.locator('#s2 .today-add').waitFor();
  const today = p.locator('#s1 .continue-today');
  await today.waitFor();
  assert.equal(await today.count(), 1);
  await today.tap();
  await p.waitForURL('**/#s2');
  const header = p.locator('.day-primary-head');
  for (const action of [header.locator('.today-add'), header.locator('.ai-intake-trigger')]) {
    const box = await action.boundingBox();
    assert.ok(box.width >= 44 && box.height >= 44 && box.x >= 0 && box.x + box.width <= 320);
  }
  await header.locator('.today-add').tap();
  const input = p.locator('.add-plan-form .apf-input').first();
  assert.ok(await input.evaluate(el => document.activeElement === el));
  await input.fill('切换入口保留文本');
  await p.locator('.add-plan-btn').tap();
  assert.equal(await input.inputValue(), '切换入口保留文本');
  await p.locator('.add-plan-form .apf-cancel').tap();
  const finalCheck = p.locator('.plan-item').last().locator('.plan-check-btn');
  await finalCheck.scrollIntoViewIfNeeded();
  assert.ok(await finalCheck.evaluate(el => {
    const { x, y, width, height } = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(x + width / 2, y + height / 2));
  }));
  assert.ok(await p.locator('#s2').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
});

test('overview progress survives 20 review switches and follows the next pending item', async t => {
  const p = await setup(t, (name, req) => {
    if (name === '/plans') return { json: [plan, { ...plan, id: 22, name: '读论文', time: '10:00' }] };
    if (name === '/checks' && req.method() === 'PUT') return { json: { done: true } };
  });
  const overview = p.locator('.day-secondary-pane-overview');
  await overview.waitFor();
  assert.equal(await overview.locator('progress').count(), 1);
  assert.equal(await p.locator('.plan-item').first().locator('.plan-tag').count(), 0);
  for (let i = 0; i < 20; i++) {
    await p.locator('.day-secondary-tab').last().press('Enter');
    await p.locator('.day-secondary-tab').first().press('Enter');
    assert.ok(await overview.locator('progress').isVisible());
  }
  await p.locator('.plan-check-btn').first().click();
  assert.deepEqual(await overview.locator('progress').evaluate(el => [el.value, el.max]), [1, 2]);
  assert.match(await overview.innerText(), /读论文/);
});

test('AI preview, inline changes, retry and restored timeline agree on Android-sized screens', async t => {
  const saved = [];
  const attempts = [];
  const p = await setup(t, (name, req) => {
    if (name === '/ai-intake') return { json: { source: 'ai', discarded: [], items: [
      { name: '晨读', type: 'todo', time: '08:30', note: '连续两小时' },
      { name: '晚间讨论', type: 'todo', time: '23:45', why: '00:15' },
    ] } };
    if (name === '/plans/batch') {
      const payload = req.postDataJSON();
      attempts.push(payload);
      if (attempts.length === 1) return false;
      saved.push(...payload.items.map((item, i) => ({ ...item, id: i + 120, scheduledDate: payload.day, sortOrder: i })));
    }
    if (name === '/plans' || name === '/plans/batch') return { json: [plan, ...saved] };
  }, { width: 360 });
  await p.setViewportSize({ width: 360, height: 700 });
  await p.locator('.ai-intake-trigger').tap();
  await p.locator('.ai-intake-input').fill('晨读和晚间讨论');
  await p.locator('.ai-intake-submit').tap();
  const cards = p.locator('.ai-intake-card');
  await cards.first().waitFor();
  const interval = cards.first().locator('.ai-intake-duration');
  assert.equal(await interval.count(), 1);
  assert.equal(await interval.inputValue(), '120');
  assert.match(await cards.first().innerText(), /手写日记/);
  assert.match(await cards.last().innerText(), /次日.*00:15/);
  await interval.fill('1441');
  assert.ok(await p.locator('.ai-intake-commit').isDisabled());
  await interval.fill('30');
  assert.doesNotMatch(await cards.first().innerText(), /手写日记/);
  await p.evaluate(() => document.documentElement.style.setProperty('--pl-keyboard-inset', '290px'));
  const panel = p.locator('.ai-intake-panel');
  assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().bottom <= 411));
  const preview = await panel.locator('.schedule-row').allTextContents();
  assert.equal(preview.length, 2);
  await p.locator('.ai-intake-commit').tap();
  const retry = panel.locator('.ai-intake-retry');
  await retry.waitFor();
  assert.ok(await retry.evaluate(el => document.activeElement === el));
  await retry.press('Enter');
  await panel.waitFor({ state: 'detached' });
  assert.deepEqual(attempts[0], attempts[1]);
  assert.equal(attempts[1].day, day);
  assert.deepEqual(attempts[1].items.map(i => [i.time, i.durationMinutes]), [['08:30', 30], ['23:45', 30]]);
  await p.reload();
  const axis = p.locator('.dsa');
  await axis.locator('.dsa-toggle').tap();
  const persisted = await axis.locator('.schedule-row').allTextContents();
  for (const text of preview) assert.ok(persisted.includes(text));
  await axis.locator('.dsa-toggle').tap();
  assert.equal(await axis.locator('.schedule-row').count(), 0);
});

test('Android back preserves intake text and candidates, parse retry and clearing are write-free', async t => {
  let parsed = 0, writes = 0;
  const p = await setup(t, name => {
    if (name === '/ai-intake') return ++parsed === 1 ? false : { json: {
      source: 'fallback', items: [{ type: 'todo', time: '16:45', name: '读书' }],
    } };
    if (name === '/plans/batch') writes++;
  }, { android: true, width: 320 });
  await p.emulateMedia({ reducedMotion: 'reduce' });
  const trigger = p.locator('.ai-intake-trigger');
  const panel = p.locator('.ai-intake-panel');
  const input = panel.locator('.ai-intake-input');
  await trigger.tap();
  await input.fill('下午读书');
  await p.evaluate(() => window.fire('keyboardWillShow', { keyboardHeight: 314 }));
  await p.waitForFunction(() => document.querySelector('.ai-intake-panel').getBoundingClientRect().bottom <= 531);
  await p.evaluate(() => window.fire('keyboardWillHide'));
  await panel.locator('.ai-intake-submit').tap();
  const retry = panel.locator('.ai-intake-retry');
  await retry.waitFor();
  assert.ok(await retry.evaluate(el => el === document.activeElement));
  await retry.tap();
  await panel.locator('.ai-intake-card-name').fill('继续读书');
  await p.evaluate(() => window.fire('backButton'));
  await panel.waitFor({ state: 'detached' });
  assert.ok(await trigger.evaluate(el => el === document.activeElement));
  await trigger.tap();
  assert.equal(await input.inputValue(), '下午读书');
  assert.equal(await panel.locator('.ai-intake-card-name').inputValue(), '继续读书');
  await panel.locator('.ai-intake-clear').tap();
  assert.equal(await input.inputValue(), '');
  assert.equal(await panel.locator('.ai-intake-commit').count(), 0);
  assert.equal(parsed, 2);
  assert.equal(writes, 0);
});
