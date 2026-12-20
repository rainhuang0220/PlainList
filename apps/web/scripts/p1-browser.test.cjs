const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('./p1-browser-fixture.cjs');

test('terminal preserves leading/trailing spaces, command-like passwords and IME input', async t => {
  const sent = [];
  const p = await setup(t, (name, req) => {
    if (name === '/auth/login') {
      sent.push(req.postDataJSON().password);
      return { status: 401, json: { error: 'wrong' } };
    }
  }, { signedIn: false });
  const field = p.locator('#term-body input');
  await field.fill('pl cd alpha');
  await field.press('Enter');
  await field.pressSequentially('pl tested  ');
  await field.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
  await field.press('Enter');
  await p.getByText(/try again/).first().waitFor();
  assert.deepEqual(sent, ['pl tested  ']);
  await field.fill('  中文  ');
  await field.dispatchEvent('compositionend');
  await field.press('Enter');
  await p.waitForFunction(() => document.querySelectorAll('.term-err').length >= 2);
  assert.deepEqual(sent, ['pl tested  ', '  中文  ']);
});

test('both auth modes expose a touch and keyboard reachable download link', async t => {
  const p = await setup(t, () => {}, { signedIn: false, width: 390 });
  for (const mode of ['terminal', 'graphic']) {
    await p.locator('.auth-graphic .ag-link').last().tap();
    await p.locator('#term-body input').waitFor();
    if (mode === 'graphic') {
      const input = p.locator('#term-body input');
      await input.fill('graphic');
      await input.press('Enter');
      await p.locator('.ag-submit').waitFor();
    }
    const link = p.locator('.auth-download');
    await link.focus();
    assert.ok(await link.evaluate(el => {
      const r = el.getBoundingClientRect();
      return document.activeElement === el && document.elementFromPoint(r.x + 3, r.y + r.height / 2) === el;
    }));
    await link.tap();
    await p.waitForURL('**/download');
    await p.goBack();
  }
});

test('offline recovery keeps token, 503 is not an empty dashboard, 401 ends the session', async t => {
  let mode = 'offline';
  const p = await setup(t, name => {
    if (name === '/auth/me' && mode === 'offline') return false;
    if (name === '/plans' && mode === 'broken') return { status: 503, json: { error: 'unavailable' } };
    if (name === '/plans' && mode === 'expired') return { status: 401, json: { error: 'expired' } };
  });
  await p.locator('.restore-error').waitFor();
  assert.equal(await p.evaluate(() => sessionStorage.getItem('pl_token')), 'alpha');
  mode = 'broken';
  await p.locator('.restore-error button').first().click();
  await p.locator('.dashboard-error').waitFor();
  assert.equal(await p.locator('#s2').count(), 0);
  mode = 'expired';
  await p.locator('.dashboard-error button').click();
  await p.locator('#term-body input').waitFor();
  assert.equal(await p.evaluate(() => sessionStorage.getItem('pl_token')), null);
});

test('editing card A survives toggling B, refreshing evidence and analysis', async t => {
  let revision = 0;
  const trait = id => ({
    id, traitKey: 'trait-' + id, title: 'title ' + id, enabled: true, confidence: 0.9, supportCount: 1,
    generatedSummary: 'suggestion ' + revision, impactRatio: 0.5, updatedAt: '2026-12-20',
  });
  const p = await setup(t, (name, req) => {
    if (name === '/user-profile') return { json: { traits: [trait(1), trait(2)] } };
    if (name === '/user-profile/2') return { json: { ...trait(2), ...req.postDataJSON() } };
    if (name === '/user-profile/analyze') {
      revision++;
      return { json: { evidenceCount: 2, traitCount: 2 } };
    }
    if (name.endsWith('/evidence')) return { json: [{ id: 1, excerpt: 'revision ' + revision, weight: 0.5 }] };
  });
  await p.locator('.user-menu-trigger').click();
  await p.locator('.user-menu-item').nth(1).click();
  const card = p.locator('.profile-card').first();
  const input = card.locator('.profile-title-input');
  await input.fill('unsaved');
  await p.locator('.profile-toggle input').nth(1).click();
  await card.locator('.profile-evidence-toggle').click();
  await p.getByText('revision 0').waitFor();
  assert.equal(await input.inputValue(), 'unsaved');
  await p.locator('.profile-analyze').click();
  await p.getByText('revision 1').waitFor();
  assert.equal(await input.inputValue(), 'unsaved');
  assert.equal(await card.locator('textarea').inputValue(), 'suggestion 1');
});

test('desktop consent comes before selecting JSON files and explains the actual fallback path', async t => {
  const p = await setup(t, name => {
    if (name === '/chatgpt-activity/connection') return { json: {
      status: 'not_connected', displayState: 'not_connected', lastActivityMethod: 'model_fallback',
    } };
    if (name === '/chatgpt-activity/sources') return { json: [] };
  });
  await p.addInitScript(() => {
    window.chosen = 0;
    window.plainlistDesktop = { chatgptLocalSync: {
      activate: async () => 'ticket', onSyncRequested: () => () => {}, stop: async () => {},
      status: async () => ({ status: 'disabled', rootName: null }),
      scan: async () => ({ status: 'disabled', digests: [] }),
      chooseDirectory: async () => { window.chosen++; return { canceled: true }; },
    } };
  });
  await p.reload();
  await p.locator('.user-menu-trigger').click();
  await p.locator('.user-menu-item').nth(2).click();
  await p.getByRole('button', { name: 'ChatGPT 活动记录' }).click();
  await p.getByText(/最近一次活动日志.*模型失败，已用规则整理/).waitFor();
  const connect = p.getByRole('button', { name: '连接本地资料库' });
  await connect.click();
  const prompt = p.getByRole('group', { name: '连接前须知' });
  for (const text of ['alpha', 'JSON', '原文片段', '模型服务', '仍保留']) assert.ok((await prompt.innerText()).includes(text));
  await prompt.getByText('取消').click();
  assert.equal(await p.evaluate(() => window.chosen), 0);
  await connect.click();
  await prompt.getByText('同意并选择目录').click();
  await p.waitForFunction(() => window.chosen === 1);
});

test('FishTime requires an explicit start before probing, then supports pause, resume and logout', async t => {
  const p = await setup(t, name => {
    if (name === '/marketplace/my-plugins') return { json: [
      { pluginId: 'theme-pack', enabled: true }, { pluginId: 'fishtime', enabled: true },
    ] };
    if (name === '/marketplace/search') return { json: { plugins: [{ id: 'fishtime', name: 'FishTime', category: 'widget' }] } };
    if (name === '/marketplace/detail/fishtime/manifest') return { json: { widgetUrl: '/widget/fishtime/' } };
  });
  let probes = 0;
  await p.route('http://127.0.0.1:18765/**', route => {
    if (route.request().url().endsWith('/api/status')) {
      probes++;
      return route.fulfill({ headers: { 'access-control-allow-origin': '*' }, json: { current_app: [] } });
    }
    return route.fulfill({ contentType: 'text/html', body: '<h1>FishTime</h1>' });
  });
  await p.addInitScript(() => {
    window.calls = [];
    window.plainlistDesktop = {
      platform: 'darwin', fishtimeLocalUrl: 'http://127.0.0.1:18765/',
      fishTime: async (id, token, action) => {
        if (id !== 5 || token !== 'alpha') throw new Error('Wrong account');
        window.calls.push(action);
        return ({ status: 'off', start: 'running', pause: 'paused', resume: 'running', stop: 'off' })[action];
      },
    };
  });
  await p.reload();
  await p.locator('.nav-widget-btn').click();
  await p.waitForFunction(() => window.calls.length === 1);
  assert.equal(probes, 0);
  await p.getByText('开启本机计时').click();
  await p.locator('iframe.wp-frame').waitFor();
  await p.getByText('暂停计时').click();
  await p.getByRole('button', { name: '继续计时' }).click();
  await p.locator('.wp-close').click();
  await p.locator('.user-menu-trigger').click();
  await p.locator('.user-menu-item-danger').click();
  await p.locator('#term-body input').waitFor();
  assert.equal(probes, 1);
  assert.deepEqual(await p.evaluate(() => window.calls), ['status', 'start', 'pause', 'resume', 'stop']);
});

test('Focus Bay checks readiness before iframe load and revokes video access on close', async t => {
  const p = await setup(t, name => {
    if (name === '/marketplace/my-plugins') return { json: [
      { pluginId: 'theme-pack', enabled: true }, { pluginId: 'focus-bay', enabled: true },
    ] };
    if (name === '/marketplace/search') return { json: { plugins: [{ id: 'focus-bay', name: 'Focus Bay', category: 'widget' }] } };
    if (name === '/marketplace/detail/focus-bay/manifest') return { json: { widgetUrl: 'http://127.0.0.1:8801' } };
  });
  let healthy = false;
  await p.route('http://127.0.0.1:8801/**', route => route.request().url().endsWith('/plainlist-ready')
    ? route.fulfill({ headers: { 'access-control-allow-origin': '*' }, json: { accountScopes: 1, widget: healthy ? 'focus-bay' : 'other' } })
    : route.fulfill({ contentType: 'text/html', body: '<h1>Focus Bay</h1>' }));
  await p.addInitScript(() => {
    window.calls = [];
    window.plainlistDesktop = { setFocusOrigin: async origin => window.calls.push(origin) };
    Object.defineProperty(navigator, 'mediaDevices', { value: {
      getUserMedia: () => { throw new Error('unexpected access'); },
    } });
  });
  await p.reload();
  await p.locator('.nav-widget-btn').click();
  await p.locator('.wp-error').waitFor();
  assert.equal(await p.locator('iframe.wp-frame').count(), 0);
  assert.deepEqual(await p.evaluate(() => window.calls), []);
  healthy = true;
  await p.getByRole('button', { name: '重新连接' }).click();
  await p.locator('iframe.wp-frame').waitFor();
  assert.equal(await p.locator('iframe.wp-frame').getAttribute('allow'), "camera 'src'; microphone 'none'");
  await p.locator('.wp-close').click();
  await p.waitForFunction(() => window.calls.length === 2);
  assert.deepEqual(await p.evaluate(() => window.calls), ['http://127.0.0.1:8801', null]);
});
