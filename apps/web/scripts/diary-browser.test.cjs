const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('./p1-browser-fixture.cjs');

const day = '2026-12-20';
const mobile = { android: true, width: 360 };

// Two browsers can share this server. A PUT is recorded even when rejected,
// so these tests also catch speculative saves before loading a base version.
function diaryServer(content, { holdRead = false } = {}) {
  let current = content === undefined ? null : { content, version: 1 };
  const writes = [];
  let release;
  const waiting = new Promise(resolve => { release = resolve; });
  const handle = async (name, req) => {
    if (name === '/reviews') {
      const params = new URL(req.url()).searchParams;
      const snapshot = current;
      if (holdRead) await waiting;
      if (params.get('versioned') !== '1') {
        return { json: snapshot ? { [day]: snapshot.content } : {} };
      }
      return { json: { entries: snapshot ? { [day]: snapshot } : {} } };
    }
    if (name === '/reviews/index') {
      return { json: current?.content.trim()
        ? [{ dateKey: day, preview: current.content.slice(0, 80), version: current.version, matches: true }]
        : [] };
    }
    if (name === '/reviews/' + day && req.method() === 'PUT') {
      const body = req.postDataJSON();
      writes.push(body);
      if (body.version === undefined) return { status: 428, json: { error: '需要版本' } };
      if (current?.version === body.version + 1 && current.content === body.content) {
        return { json: { ok: true, version: current.version } };
      }
      if (body.version !== (current?.version ?? 0)) {
        return { status: 409, json: { error: '日记已更改' } };
      }
      current = { content: body.content, version: body.version + 1 };
      return { json: { ok: true, version: current.version } };
    }
  };
  return { handle, release, writes, read: () => current };
}

async function openDiary(t, server, options = mobile) {
  const p = await setup(t, server.handle, options);
  await p.emulateMedia({ reducedMotion: 'reduce' });
  const tab = p.locator('.day-secondary-tab').last();
  if (options.android) await tab.tap();
  else await tab.click();
  const box = p.locator('.review-textarea');
  await box.waitFor();
  return { p, box };
}

async function ime(p, box) {
  await box.focus();
  const session = await p.context().newCDPSession(p);
  return {
    compose: text => session.send('Input.imeSetComposition', {
      text, selectionStart: text.length, selectionEnd: text.length,
    }),
    commit: text => session.send('Input.insertText', { text }),
  };
}

test('Android IME before a late diary read cannot write an empty or provisional body', async t => {
  const server = diaryServer('已保存在服务器的整篇日记', { holdRead: true });
  const { p, box } = await openDiary(t, server);
  const keyboard = await ime(p, box);
  await keyboard.compose('ni');
  assert.equal(await box.inputValue(), 'ni');
  await p.waitForTimeout(650); // Longer than the autosave window.
  assert.deepEqual(server.writes, []);
  assert.equal(await p.locator('.review-save-hint.saved').count(), 0);
  await keyboard.commit('你');
  await p.evaluate(() => window.fire('appStateChange', { isActive: false }));
  await p.waitForTimeout(500);
  assert.deepEqual(server.writes, []);
  server.release();
  await compare(p, '你', '已保存在服务器的整篇日记');
  await p.locator('.review-use-server').tap();
  await p.locator('.review-conflict').waitFor({ state: 'hidden' });
  assert.equal(await box.inputValue(), '已保存在服务器的整篇日记');
  assert.equal(await p.locator('.review-recovery pre').textContent(), '你');
  assert.deepEqual(server.writes, []);
});

async function compare(p, local, remote) {
  await p.locator('.review-conflict').waitFor();
  await p.waitForFunction(value => {
    const el = document.querySelector('.review-remote-text');
    return (el?.value ?? el?.textContent) === value;
  }, remote);
  const text = selector => p.locator(selector).evaluate(el => el.value ?? el.textContent);
  assert.equal(await text('.review-local-text'), local);
  assert.equal(await text('.review-remote-text'), remote);
}

async function waitForDiary(p, expected) {
  await p.waitForFunction(value => document.querySelector('.review-textarea')?.value === value, expected);
}

async function save(editor, content) {
  const [reply] = await Promise.all([
    editor.p.waitForResponse(r => r.url().endsWith('/reviews/' + day) && r.request().method() === 'PUT'),
    editor.box.fill(content),
  ]);
  assert.equal(reply.status(), 200);
  await editor.p.locator('.review-save-hint.saved').waitFor();
}

test('an Android cached diary follows the year index, an open date and foreground changes from another device', async t => {
  const server = diaryServer('手机首次读取');
  const { p, box } = await openDiary(t, server);
  await waitForDiary(p, '手机首次读取');
  const desktop = await openDiary(t, server, { width: 1366 });
  await waitForDiary(desktop.p, '手机首次读取');

  // No resume yet. Opening a freshly loaded index should invalidate stale bodies.
  await save(desktop, '电脑改写');
  await p.locator('a[href="#s5"]').tap();
  await p.locator('.year-journal-card-preview').filter({ hasText: /^电脑改写$/ }).waitFor();
  await p.locator('.year-journal-card-head').tap();
  await p.locator('.year-journal-card-content').filter({ hasText: /^电脑改写$/ }).waitFor();
  await p.locator('.cal-mobile-month .today').tap();
  await p.locator('.day-popover-review-text').filter({ hasText: /^电脑改写$/ }).waitFor();

  // Background the phone with a date card open, then update the desktop.
  await p.evaluate(() => window.fire('appStateChange', { isActive: false }));
  await save(desktop, '电脑再次更新');
  await p.evaluate(() => window.fire('resume'));
  await p.locator('.day-popover-review-text').filter({ hasText: /^电脑再次更新$/ }).waitFor();
  await p.evaluate(() => window.fire('backButton'));
  await p.locator('.day-popover').waitFor({ state: 'hidden' });
  await p.locator('.year-journal-card-content').filter({ hasText: /^电脑再次更新$/ }).waitFor();
  await p.locator('a[href="#s2"]').tap();
  await waitForDiary(p, '电脑再次更新');
  await box.focus();
  await box.press('End');
  await box.press('!');
  await p.locator('.review-save-hint.saved').waitFor();
  assert.deepEqual(server.read(), { content: '电脑再次更新!', version: 4 });
  assert.deepEqual(server.writes.map(write => write.version), [1, 2, 3]);
});

test('a read resolving mid-composition waits for cancellation before showing the original text', async t => {
  const server = diaryServer('原文', { holdRead: true });
  const { p, box } = await openDiary(t, server);
  const keyboard = await ime(p, box);
  await keyboard.compose('ni');
  const reply = p.waitForResponse(r => new URL(r.url()).pathname === '/api/reviews');
  server.release();
  await reply;
  await p.waitForTimeout(500);
  assert.equal(await box.inputValue(), 'ni');
  assert.deepEqual(server.writes, []);
  await keyboard.compose(''); // Chromium cancels composition.
  await waitForDiary(p, '原文');
  await p.evaluate(() => window.fire('appStateChange', { isActive: false }));
  await p.waitForTimeout(500);
  assert.deepEqual(server.writes, []);
  assert.equal(await p.locator('.review-conflict').count(), 0);
  await save({ p, box }, '原文补记');
  assert.deepEqual(server.writes, [{ content: '原文补记', version: 1 }]);
});

test('Android composition commits only the chosen Han character, and a deliberate clear still saves', async t => {
  const server = diaryServer('早上');
  const { p, box } = await openDiary(t, server);
  await waitForDiary(p, '早上');
  const keyboard = await ime(p, box);
  await box.press('End');
  await keyboard.compose('ni');
  await p.evaluate(() => window.fire('appStateChange', { isActive: false }));
  await p.evaluate(() => window.fire('resume'));
  await p.waitForTimeout(500);
  assert.equal(await box.inputValue(), '早上ni');
  await keyboard.compose('');
  assert.equal(await box.inputValue(), '早上');
  await p.waitForTimeout(500);
  assert.deepEqual(server.writes, []);
  await keyboard.compose('hao');
  await keyboard.commit('好');
  await p.locator('.review-save-hint.saved').waitFor();
  assert.equal(await box.inputValue(), '早上好');
  assert.deepEqual(server.writes, [{ content: '早上好', version: 1 }]);
  await save({ p, box }, '');
  assert.deepEqual(server.read(), { content: '', version: 3 });
  await p.reload();
  await p.locator('.day-secondary-tab').last().tap();
  await p.locator('.review-save-row').waitFor();
  assert.equal(await box.inputValue(), '');
  await save({ p, box }, '清空后再写');
  assert.deepEqual(server.writes.at(-1), { content: '清空后再写', version: 3 });
});

test('a stale Android draft cannot auto-overwrite another device, even during conflict resolution', async t => {
  const server = diaryServer('原文');
  const { p, box } = await openDiary(t, server);
  await waitForDiary(p, '原文');
  const desktop = await openDiary(t, server, { width: 1366 });
  await waitForDiary(desktop.p, '原文');
  await save(desktop, '另一设备修改');
  // Keep typing while the first save is in flight. A rejected save must
  // preserve the newer local draft and must not auto-retry on the new base.
  let release;
  const suspended = new Promise(resolve => { release = resolve; });
  await p.route('**/reviews/' + day, async route => {
    await suspended;
    await route.fallback();
  }, { times: 1 });
  await Promise.all([
    p.waitForRequest(req => req.url().endsWith('/reviews/' + day) && req.method() === 'PUT'),
    box.fill('手机'),
  ]);
  await box.fill('手机草稿');
  release();
  await compare(p, '手机草稿', '另一设备修改');
  assert.deepEqual(server.writes.at(-1), { content: '手机', version: 1 });
  await p.evaluate(() => {
    window.fire('appStateChange', { isActive: false });
    window.fire('resume');
  });
  const decisions = [];
  p.on('dialog', async dialog => {
    decisions.push(dialog.type());
    if (decisions.length === 1) await dialog.dismiss();
    else await dialog.accept();
  });
  const keepLocal = p.locator('.review-use-local');
  await keepLocal.tap();
  assert.deepEqual(decisions, ['confirm']);
  await compare(p, '手机草稿', '另一设备修改');
  assert.equal(server.writes.length, 2);

  // The second device can save again after the user compared the two copies.
  await save(desktop, '另一设备再次修改');
  await keepLocal.tap();
  await compare(p, '手机草稿', '另一设备再次修改');
  assert.deepEqual(server.read(), { content: '另一设备再次修改', version: 3 });
  assert.deepEqual(server.writes.at(-1), { content: '手机草稿', version: 2 });
  await keepLocal.tap();
  await p.locator('.review-conflict').waitFor({ state: 'hidden' });
  await p.locator('.review-save-hint.saved').waitFor();
  assert.deepEqual(decisions, ['confirm', 'confirm', 'confirm']);
  assert.deepEqual(server.read(), { content: '手机草稿', version: 4 });
  assert.deepEqual(server.writes.map(write => write.version), [1, 1, 2, 2, 3]);
});

test('an unsaved first entry stays local until the empty day is actually confirmed', async t => {
  const server = diaryServer(undefined, { holdRead: true });
  const { p, box } = await openDiary(t, server);
  await box.fill('第一篇');
  await p.waitForTimeout(500);
  assert.deepEqual(server.writes, []);
  server.release();
  await p.locator('.review-save-hint.saved').waitFor();
  assert.deepEqual(server.writes, [{ content: '第一篇', version: 0 }]);
  assert.equal(await box.inputValue(), '第一篇');
  await save({ p, box }, '第一篇补充');
  assert.deepEqual(server.read(), { content: '第一篇补充', version: 2 });
});

test('an old server without a versioned response never unlocks a blind diary write', async t => {
  const writes = [];
  const p = await setup(t, (name, req) => {
    if (name === '/reviews') return { json: { [day]: '旧版日记' } };
    if (name === '/reviews/' + day) writes.push(req.postDataJSON());
  }, mobile);
  await p.locator('.day-secondary-tab').last().tap();
  await p.locator('.review-load-error').waitFor();
  assert.equal(await p.locator('.review-textarea:read-write').count(), 0);
  await p.evaluate(() => window.fire('appStateChange', { isActive: false }));
  assert.deepEqual(writes, []);
});

test('cancelling Chinese composition after Select All cannot erase the existing diary', async t => {
  const server = diaryServer('一整篇日记');
  const { p, box } = await openDiary(t, server);
  await waitForDiary(p, '一整篇日记');
  const keyboard = await ime(p, box);
  await box.selectText();
  await keyboard.compose('ni');
  assert.equal(await box.inputValue(), 'ni');
  // Chromium leaves the textarea empty when cancelling a replacement.
  // This is distinct from the explicit clear exercised above.
  await keyboard.compose('');
  await p.waitForTimeout(500);
  assert.equal(await box.inputValue(), '一整篇日记');
  assert.deepEqual(server.writes, []);
  await box.selectText();
  await keyboard.compose('ni');
  await keyboard.commit('你');
  await p.locator('.review-save-hint.saved').waitFor();
  assert.deepEqual(server.writes, [{ content: '你', version: 1 }]);
});

test('Android activation alone refreshes a clean diary without depending on a second resume callback', async t => {
  const server = diaryServer('手机读到的原文');
  const { p } = await openDiary(t, server);
  await waitForDiary(p, '手机读到的原文');
  await p.evaluate(() => window.fire('appStateChange', { isActive: false }));
  const desktop = await openDiary(t, server, { width: 1366 });
  await waitForDiary(desktop.p, '手机读到的原文');
  await save(desktop, '异地编辑');
  await p.evaluate(() => window.fire('appStateChange', { isActive: true }));
  await waitForDiary(p, '异地编辑');
  assert.equal(server.writes.length, 1);
});
