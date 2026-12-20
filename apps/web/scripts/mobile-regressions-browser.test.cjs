const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('./p1-browser-fixture.cjs');

const android = { android: true, width: 360 };
const today = '2026-12-20';
const habit = { id: 1, type: 'habit', name: '阅读', time: '09:00', visibleFrom: '2026-12-14', sortOrder: 1 };

test('layout resize before keyboard show, rotation, hide and reopen keep the intake usable', async t => {
  const p = await setup(t, () => {}, android);
  await p.emulateMedia({ reducedMotion: 'reduce' });
  await p.locator('.ai-intake-trigger').tap();
  await p.locator('.ai-intake-input').fill('今晚阅读');
  const resize = async (width, height) => {
    await p.setViewportSize({ width, height });
    await p.waitForFunction(h => document.documentElement.style.getPropertyValue('--pl-visible-height') === h + 'px', height);
  };
  await resize(360, 530);
  await p.evaluate(() => window.fire('keyboardWillShow', { keyboardHeight: 314 }));
  await p.locator('html.pl-editing').waitFor();
  assert.equal(await p.evaluate(() => document.documentElement.style.getPropertyValue('--pl-keyboard-inset')), '0px');
  await p.setViewportSize({ width: 844, height: 195 });
  await p.evaluate(() => window.fire('keyboardDidShow', { keyboardHeight: 165 }));
  await p.waitForFunction(() => document.querySelector('.ai-intake-panel').clientHeight >= 185);
  for (const selector of ['.ai-intake-input', '.ai-intake-submit']) {
    await p.locator(selector).scrollIntoViewIfNeeded();
    const box = await p.locator(selector).boundingBox();
    assert.ok(box.y >= 0 && box.y + box.height <= 196, JSON.stringify(box));
  }
  await p.evaluate(() => window.fire('keyboardDidHide'));
  await resize(844, 360);
  await resize(844, 195);
  await p.evaluate(() => window.fire('keyboardWillShow', { keyboardHeight: 165 }));
  await p.locator('html.pl-editing').waitFor();
  assert.equal(await p.locator('.ai-intake-input').inputValue(), '今晚阅读');
  assert.ok((await p.locator('.ai-intake-panel').boundingBox()).height >= 185);
});

test('landscape Android intake fits the editor and actions above a tall keyboard without scrolling', async t => {
  const parsed = [];
  const p = await setup(t, (name, request) => {
    if (name === '/ai-intake') {
      parsed.push(request.postDataJSON().text);
      return { json: { source: 'ai', items: [{ type: 'todo', time: '20:00', name: '阅读' }] } };
    }
  }, android);
  await p.emulateMedia({ reducedMotion: 'reduce' });
  await p.locator('.ai-intake-trigger').tap();
  const panel = p.locator('.ai-intake-panel');
  const input = panel.locator('.ai-intake-input');
  await input.fill('今晚阅读');
  await p.setViewportSize({ width: 764, height: 93 });
  await p.waitForFunction(() => document.documentElement.style.getPropertyValue('--pl-visible-height') === '93px');

  // Locator taps may scroll an off-screen button into view. Check all targets
  // before tapping and use the screen coordinates available to the user.
  async function checkControls() {
    const targets = {};
    for (const name of ['input', 'submit', 'clear', 'close', 'counter']) {
      const el = panel.locator('.ai-intake-' + name);
      const box = await el.boundingBox();
      assert.ok(box && box.y >= 0 && box.y + box.height <= 93 && box.x >= 0 && box.x + box.width <= 764,
        name + ' outside visible viewport: ' + JSON.stringify(box));
      if (name === 'counter') continue;
      assert.ok(box.width >= 44 && box.height >= 44, name + ' target too small');
      const center = [box.x + box.width / 2, box.y + box.height / 2];
      assert.ok(await el.evaluate((node, point) => node.contains(document.elementFromPoint(...point)), center), name);
      targets[name] = center;
    }
    return targets;
  }
  assert.equal(await panel.locator('.ai-intake-counter').textContent(), '4/2000');
  // Resize may precede the keyboard callback, or be the only signal.
  await checkControls();
  await p.evaluate(() => window.fire('keyboardDidShow', { keyboardHeight: 267 }));
  await p.locator('html.pl-editing').waitFor();
  const targets = await checkControls();
  await p.touchscreen.tap(...targets.submit);
  await panel.locator('.ai-intake-card-name').waitFor({ state: 'attached' });
  assert.deepEqual(parsed, ['今晚阅读']);
  await p.touchscreen.tap(...(await checkControls()).clear);
  assert.equal(await input.inputValue(), '');
  await panel.locator('.ai-intake-card-name').waitFor({ state: 'detached' });

  await p.evaluate(() => window.fire('keyboardDidHide'));
  await p.setViewportSize({ width: 764, height: 360 });
  await panel.locator('.ai-intake-subtitle').waitFor();
  await input.fill('明早散步');
  await p.evaluate(() => {
    document.documentElement.style.setProperty('--safe-top', '24px');
    document.documentElement.style.setProperty('--safe-left', '40px');
    window.fire('keyboardDidShow', { keyboardHeight: 267 });
  });
  await p.waitForFunction(() => document.documentElement.style.getPropertyValue('--pl-keyboard-inset') === '267px');
  await p.touchscreen.tap(...(await checkControls()).close);
  await panel.waitFor({ state: 'detached' });
  assert.deepEqual(parsed, ['今晚阅读']);
});

test('Android back while A is saving leaves the new duration for B intact', async t => {
  const writes = [];
  let release;
  const hold = new Promise(resolve => { release = resolve; });
  const p = await setup(t, async (path, request) => {
    if (path === '/plans') return { json: [habit, { ...habit, id: 2, name: '练字', time: '10:00', sortOrder: 2 }] };
    if (path === '/checks' && request.method() === 'PUT') {
      const check = request.postDataJSON();
      writes.push(check);
      if (writes.length === 1) await hold;
      return { json: check };
    }
  }, android);
  await p.locator('a[href="#s5"]').tap();
  await p.locator('.cal-mobile-month .today').tap();
  const more = p.locator('.day-popover-more');
  await more.first().tap();
  await p.locator('.day-task-menu-item').first().tap();
  await p.locator('.day-task-menu[aria-busy=true]').waitFor();
  await p.evaluate(() => window.fire('backButton'));
  await more.last().tap();
  await p.locator('.day-task-menu-item').last().tap();
  const input = p.locator('.day-task-menu-input');
  await input.fill('125');
  const saved = p.waitForResponse(r => r.url().endsWith('/checks') && r.request().method() === 'PUT');
  release();
  await saved;
  await p.waitForFunction(() => document.querySelector('.day-popover-item.done'));
  assert.equal(await input.inputValue(), '125');
  await input.press('Enter');
  await p.locator('.day-task-menu').waitFor({ state: 'detached' });
  assert.deepEqual(writes, [
    { date: today, planId: 1, done: true },
    { date: today, planId: 2, done: true, actualMinutes: 125 },
  ]);
});

test('weekly content remains formatted and escaped without WebView replaceAll', async t => {
  const p = await setup(t, name => {
    if (name === '/reviews/weekly-summary') return { json: {
      status: 'ready', weekStart: '2026-12-14', weekEnd: today,
      content: { narrativeMarkdown: '**周报正文**\n\n- <script>\n- [链接](https://example.org/?a=1&b=2)' },
    } };
  }, android);
  await p.evaluate(() => Reflect.deleteProperty(String.prototype, 'replaceAll'));
  await p.locator('a[href="#s3"]').tap();
  await p.locator('.weekly-prose strong').filter({ hasText: '周报正文' }).waitFor();
  assert.equal(await p.locator('.weekly-prose li').first().textContent(), '<script>');
  assert.equal(await p.locator('.weekly-prose a').getAttribute('href'), 'https://example.org/?a=1&b=2');
});

test('at 320px zero check-ins have no best day, all dates are reachable and only visible charts initialize', async t => {
  const p = await setup(t, path => {
    if (path === '/plans') return { json: [habit] };
  }, { ...android, width: 320 });
  await p.emulateMedia({ reducedMotion: 'reduce' });
  await p.locator('a[href="#s3"]').tap();
  const views = p.locator('#s3 .week-view-switch-btn');
  await views.last().tap();
  const days = p.locator('#s3 .week-days-row');
  await days.waitFor();
  await p.locator('#s3 .week-days-hint').waitFor();
  assert.equal(await days.locator('.week-day-card').count(), 7);
  await days.evaluate(el => { el.scrollLeft = el.scrollWidth; });
  const sunday = await days.locator('.week-day-card').last().boundingBox();
  assert.ok(sunday.x >= 0 && sunday.x + sunday.width <= 320);
  const active = p.locator('#s3 .insight-item').filter({ hasText: '活跃天数' });
  assert.equal(await active.locator('.insight-val').textContent(), '0');
  assert.match(await active.innerText(), /7 天/);
  assert.equal(await p.getByText('最佳日期', { exact: true }).count(), 0);
  const switches = p.locator('#s3 .week-chart-switch-btn');
  const buttons = await p.locator('#s3 .week-chart-switch-btn, #s3 .week-view-switch-btn')
    .evaluateAll(nodes => nodes.map(el => [el.offsetWidth, el.offsetHeight]));
  assert.equal(buttons.length, 5);
  assert.ok(buttons.every(([w, h]) => w >= 44 && h >= 44));
  const charts = p.locator('#s3 .charts-row svg');
  await charts.first().waitFor();
  assert.equal(await charts.count(), 1);
  async function verifyChart() {
    await p.waitForFunction(() => document.querySelector('#s3 .chart-card.active svg')?.getBoundingClientRect().width > 100);
    assert.ok(await p.locator('#s3').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  }
  for (const i of [1, 2, 0, 2, 1]) {
    await switches.nth(i).tap();
    assert.equal(await switches.nth(i).getAttribute('aria-pressed'), 'true');
    await verifyChart();
  }
  await p.setViewportSize({ width: 844, height: 360 });
  await p.waitForFunction(() => Array.from(document.querySelectorAll('#s3 .charts-row svg'))
    .filter(el => el.getBoundingClientRect().width > 300).length === 3);
  await p.setViewportSize({ width: 320, height: 760 });
  await views.first().tap();
  await views.last().tap();
  await verifyChart();
});
