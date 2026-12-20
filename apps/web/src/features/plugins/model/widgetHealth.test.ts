import { afterEach, expect, it, vi } from 'vitest';
import { checkWidget } from './widgetHealth';

afterEach(() => vi.unstubAllGlobals());
const signal = new AbortController().signal;

it('does not load another service occupying the configured local widget port', async () => {
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn() } });
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ ok: true }))
    .mockResolvedValueOnce(Response.json({ widget: 'focus-bay', accountScopes: 1 }));
  vi.stubGlobal('fetch', fetch);
  const check = () => checkWidget('focus-bay', 'http://127.0.0.1:8800', signal);
  await expect(check()).rejects.toThrow('8800');
  await check();
  expect(fetch).toHaveBeenLastCalledWith('http://127.0.0.1:8800/plainlist-ready',
    expect.objectContaining({ credentials: 'omit', signal }));
});

it('checks the proxied FishTime status and ignores unrelated external widgets', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ configured: false, current_app: [] }));
  vi.stubGlobal('fetch', fetch);
  vi.stubGlobal('window', { location: { origin: 'https://app.invalid' } });
  await checkWidget('fishtime', 'https://app.invalid/widget/fishtime/', signal);
  await checkWidget('demo', 'https://example.invalid/', signal);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch.mock.calls[0][0]).toBe('https://app.invalid/widget/fishtime/api/status');
});

it('rejects a remote or incompatible Focus Bay before any camera request', async () => {
  const fetch = vi.fn();
  const getUserMedia = vi.fn();
  vi.stubGlobal('fetch', fetch);
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
  await expect(checkWidget('focus-bay', 'https://remote.invalid', signal)).rejects.toThrow('本机');
  vi.stubGlobal('isSecureContext', false);
  await expect(checkWidget('focus-bay', 'http://127.0.0.1:8800', signal)).rejects.toThrow('摄像头');
  expect(fetch).not.toHaveBeenCalled();
  expect(getUserMedia).not.toHaveBeenCalled();
});

it('supports the local service configured on another port after checking its marker', async () => {
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn() } });
  const fetch = vi.fn().mockResolvedValue(Response.json({ widget: 'focus-bay', accountScopes: 1 }));
  vi.stubGlobal('fetch', fetch);
  await checkWidget('focus-bay', 'http://127.0.0.1:8801', signal);
  expect(fetch.mock.calls[0][0]).toEqual('http://127.0.0.1:8801/plainlist-ready');
});
