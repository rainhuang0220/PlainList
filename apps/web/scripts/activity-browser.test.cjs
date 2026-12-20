const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('./p1-browser-fixture.cjs');

test('320 px Android WebView and history views expose partial sync, failed reads and recovery', async t => {
  let syncState = 'offline';
  let attempts = 0;
  const page = await setup(t, path => {
    if (path === '/chatgpt-activity/connection' && syncState === 'offline') return { status: 503, json: { error: 'offline' } };
    if (path === '/chatgpt-activity/connection') return { json: {
      status: 'connected', viaDesktop: true, syncState, checked: 17, processed: 11, displayState: 'ready',
    } };
    if (path === '/reviews/weekly-history') {
      if (++attempts === 1) return { status: 503, json: { error: 'offline' } };
      return { json: { weekly: [{ weekStart: '2026-12-07', weekEnd: '2026-12-13', narrativeMarkdown: '历史阅读恢复' }] } };
    }
  }, { width: 320, android: true });
  await page.evaluate(() => { delete AbortSignal.prototype.throwIfAborted; });
  await page.locator('.user-menu-trigger').click();
  await page.locator('.user-menu-item').nth(2).click();
  await page.getByRole('button', { name: 'ChatGPT 活动记录' }).click();
  const panel = page.locator('.chatgpt-source');
  await panel.getByText('暂时无法确认同步状态').waitFor();
  assert.equal(await panel.getByText(/尚未连接/).count(), 0);
  syncState = 'partial';
  await panel.getByRole('button', { name: '刷新连接状态' }).click();
  await panel.getByText('部分同步成功').waitFor();
  assert.equal(await panel.getByText('重新选择资料库').count(), 0);
  assert.equal(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
  syncState = 'unavailable';
  await panel.getByRole('button', { name: '刷新连接状态' }).click();
  await panel.getByText('资料库暂不可读').waitFor();
  await panel.getByRole('button', { name: '查看周度洞察' }).click();
  const reader = page.locator('.weekly-insight');
  await reader.getByText(/资料库暂不可读/).waitFor();
  await reader.getByText('重新读取').click();
  await reader.getByText('历史阅读恢复').waitFor();
  assert.equal(await reader.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
  assert.equal(attempts, 2);
});

test('a locally paused desktop can retry the server status without restarting the library', async t => {
  let reports = 0;
  const page = await setup(t, (path, req) => {
    if (path === '/chatgpt-activity/connection') {
      if (req.method() === 'POST' && req.postDataJSON().syncState === 'paused' && ++reports === 1) {
        return { status: 503, json: { error: 'offline' } };
      }
      return { json: { status: 'connected', viaDesktop: true, syncState: reports === 2 ? 'paused' : 'complete' } };
    }
  });
  await page.addInitScript(() => {
    let paused = false;
    window.scanCount = 0;
    window.plainlistDesktop = { chatgptLocalSync: {
      activate: async () => 'isolated-ticket',
      stop: async () => {},
      onSyncRequested: () => () => {},
      status: async () => ({ rootName: 'fixtures', status: paused ? 'paused' : 'enabled' }),
      setPaused: async (_, value) => { paused = value; },
      scan: async () => {
        window.scanCount++;
        return { status: 'enabled', checked: 0, changed: 0, skipped: 0, digests: [] };
      },
      acknowledge: async () => {},
    } };
  });
  await page.reload();
  await page.locator('.user-menu-trigger').click();
  await page.locator('.user-menu-item').nth(2).click();
  await page.getByRole('button', { name: 'ChatGPT 活动记录' }).click();
  const panel = page.locator('.chatgpt-source');
  await panel.getByRole('button', { name: '暂停', exact: true }).click();
  await panel.getByText('同步已暂停').waitFor();
  await panel.getByRole('button', { name: '重试更新账号状态' }).click();
  await panel.getByRole('button', { name: '重试更新账号状态' }).waitFor({ state: 'hidden' });
  assert.equal(reports, 2);
  assert.equal(await page.evaluate(() => window.scanCount), 1);
});

test('a revoked profile marker leaves the page even if the refresh fails', async t => {
  let failed = false;
  const page = await setup(t, path => {
    if (path === '/user-profile') return failed ? { status: 503, json: { error: 'offline' } } : {
      json: { traits: [{ id: 4, traitKey: 'user_portrait', title: '画像', generatedSummary: 'XYZ-portrait',
        effectiveSummary: 'XYZ-portrait', supportCount: 1, impactRatio: 0.5 }] },
    };
  });
  await page.locator('.user-menu-trigger').click();
  await page.locator('.user-menu-item').nth(1).click();
  await page.getByText('XYZ-portrait').waitFor();
  failed = true;
  await page.evaluate(() => window.dispatchEvent(new Event('chatgpt-activity:synced')));
  await page.locator('.profile-error').waitFor();
  assert.equal((await page.locator('.profile-settings').innerText()).includes('XYZ-portrait'), false);
});
