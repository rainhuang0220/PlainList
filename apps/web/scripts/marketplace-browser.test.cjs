const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('./p1-browser-fixture.cjs');

const plugins = Array.from({ length: 18 }, (_, i) => ({
  id: 'demo-' + i, name: 'Sample ' + i, category: 'widget', author: 'demo',
  latestVersion: '1.2.3', description: 'Demo for offline marketplace tests', tags: ['sample'],
  capabilities: [], downloadCount: i,
}));

test('390px marketplace preserves the list and retries only the selected action', async t => {
  const installs = [];
  let detailAttempts = 0;
  let installed = false;
  let releaseInstall;
  const holdInstall = new Promise(resolve => { releaseInstall = resolve; });
  const p = await setup(t, async (path, req) => {
    if (path === '/marketplace/search') {
      const params = new URL(req.url()).searchParams;
      const matches = params.get('q') === 'Sample' && params.get('category') === 'widget'
        && params.get('sortBy') === 'newest' ? plugins : [];
      return { json: { plugins: matches, total: matches.length, page: 1, pageSize: 20 } };
    }
    if (path === '/marketplace/my-plugins') {
      const json = [{ pluginId: 'theme-pack', enabled: true }];
      if (installed) json.push({ pluginId: 'demo-12', enabled: true });
      return { json };
    }
    if (path === '/marketplace/my-plugins/install') {
      installs.push(req.postDataJSON().pluginId);
      if (installs.length === 1) {
        await holdInstall;
        return { status: 503, json: { error: 'offline' } };
      }
      installed = true;
      return { json: { ok: true } };
    }
    if (path === '/marketplace/detail/demo-12') {
      if (!detailAttempts++) return { status: 503, json: { error: 'offline' } };
      return { json: plugins[12] };
    }
    if (path.endsWith('/versions')) return { json: [] };
    if (path.endsWith('/manifest')) return { json: {} };
  }, { width: 390 });
  await p.locator('#nav-marketplace').tap();
  assert.equal(await p.locator('.mp-detail').isVisible(), false);
  assert.ok((await p.locator('.mp-sidebar').boundingBox()).width >= 380);
  await p.locator('.mp-tab').nth(2).tap();
  await p.locator('.mp-sort-btn').nth(1).tap();
  await p.locator('.mp-search').fill('Sample');
  const card = p.locator('.mp-item').nth(12);
  await card.scrollIntoViewIfNeeded();
  const list = p.locator('.mp-list');
  const before = await list.evaluate(el => el.scrollTop);
  assert.ok(before > 0);
  await card.tap();
  await p.locator('.mp-detail-error .mp-retry').tap();
  await p.locator('.mp-detail-name').waitFor();
  assert.equal(await p.locator('.mp-detail-name').textContent(), 'Sample 12');
  assert.equal(await p.locator('.mp-sidebar').isVisible(), false);
  assert.ok((await p.locator('.mp-detail').boundingBox()).width >= 380);
  assert.ok(await p.locator('.mp-detail').evaluate(el => el.scrollWidth <= el.clientWidth));
  const action = p.locator('.mp-detail-actions .primary');
  await action.tap();
  await p.locator('.mp-action-pending').waitFor();
  assert.ok(await action.isDisabled());
  releaseInstall();
  await p.locator('.mp-action-error .mp-retry').tap();
  await p.locator('.mp-detail-actions .danger').waitFor();
  assert.deepEqual(installs, ['demo-12', 'demo-12']);
  assert.equal(detailAttempts, 2);
  await p.locator('.mp-back').tap();
  await card.waitFor();
  assert.equal(await p.locator('.mp-search').inputValue(), 'Sample');
  assert.ok(await p.locator('.mp-tab').nth(2).evaluate(el => el.classList.contains('active')));
  assert.ok(await p.locator('.mp-sort-btn').nth(1).evaluate(el => el.classList.contains('active')));
  assert.equal(await list.evaluate(el => el.scrollTop), before);
  assert.ok(await card.evaluate(el => el === document.activeElement));
});

test('desktop rapid selection never installs a plugin from a late response', async t => {
  const installs = [];
  let releaseDetail;
  const firstDetail = new Promise(resolve => { releaseDetail = resolve; });
  const p = await setup(t, async (path, req) => {
    if (path === '/marketplace/search') {
      return { json: { plugins: plugins.slice(0, 2), total: 2, page: 1, pageSize: 20 } };
    }
    if (path === '/marketplace/my-plugins/install') {
      installs.push(req.postDataJSON().pluginId);
      return { json: { ok: true } };
    }
    if (path === '/marketplace/my-plugins') {
      return { json: ['theme-pack', ...installs].map(pluginId => ({ pluginId, enabled: true })) };
    }
    if (path === '/marketplace/detail/demo-0') {
      await firstDetail;
      return { json: plugins[0] };
    }
    if (path === '/marketplace/detail/demo-1') return { json: plugins[1] };
    if (path.endsWith('/versions')) return { json: [] };
    if (path.endsWith('/manifest')) return { json: {} };
  });
  await p.locator('#nav-marketplace').click();
  const firstRequested = p.waitForRequest('**/marketplace/detail/demo-0');
  await p.locator('.mp-item').first().click();
  await firstRequested;
  await p.locator('.mp-item').last().click();
  await p.locator('.mp-detail-name').waitFor();
  assert.ok(await p.locator('.mp-sidebar').isVisible());
  const firstReleased = p.waitForResponse('**/marketplace/detail/demo-0');
  releaseDetail();
  await (await firstReleased).finished();
  await p.locator('.mp-detail-actions .primary').click();
  await p.locator('.mp-detail-actions .danger').waitFor();
  assert.deepEqual(installs, ['demo-1']);
  assert.equal(await p.locator('.mp-detail-name').textContent(), 'Sample 1');
});
