const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createWidgetPermissions } = require('./widget-permissions.cjs');

test('only a local Focus Bay subframe can request video without audio', () => {
  const origin = 'http://127.0.0.1:8800';
  const { allows: canUseWidgetPermission, setFocusOrigin } = createWidgetPermissions();
  setFocusOrigin(origin);
  const details = { mediaTypes: ['video'], isMainFrame: false };
  assert.ok(canUseWidgetPermission('media', origin, details));
  assert.ok(canUseWidgetPermission('media', origin, { mediaType: 'video' }));
  for (const permission of ['microphone', 'display-capture', 'usb']) {
    assert.equal(canUseWidgetPermission(permission, origin, details), false);
  }
  for (const source of ['https://remote.invalid', origin + '1', 'file:///index.html']) {
    assert.equal(canUseWidgetPermission('media', source, details), false);
  }
  for (const data of [{ isMainFrame: true, mediaTypes: ['video'] }, { mediaTypes: ['audio', 'video'] }, {}]) {
    assert.equal(canUseWidgetPermission('media', origin, data), false);
  }
});

test('a verified custom port is scoped to the active panel and revoked on close', () => {
  const policy = createWidgetPermissions();
  const url = 'http://127.0.0.1:8801';
  const allow = () => policy.allows('media', url, { mediaTypes: ['video'], isMainFrame: false });
  assert.equal(allow(), false);
  assert.throws(() => policy.setFocusOrigin('https://site.invalid'));
  policy.setFocusOrigin(url);
  assert.ok(allow());
  assert.equal(policy.allows('media', url + '0', { mediaTypes: ['video'] }), false);
  policy.setFocusOrigin(null);
  assert.equal(allow(), false);
});
