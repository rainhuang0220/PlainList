import { expect, it } from 'vitest';
import { focusFrameUrl } from './focusScope';

it('binds the local history to both the authenticated account and service instance', async () => {
  const local = 'http://127.0.0.1:8800/';
  const a = await focusFrameUrl(local, 17, 'https://one.invalid');
  expect(a).toMatch(/^http:\/\/127\.0\.0\.1:8800\/#pl-scope=[a-f0-9]{64}$/);
  expect(await focusFrameUrl(local, 18, 'https://one.invalid')).not.toBe(a);
  expect(await focusFrameUrl(local, 17, 'https://two.invalid')).not.toBe(a);
  expect(await focusFrameUrl(local, 17, 'https://one.invalid/')).toBe(a);
  await expect(focusFrameUrl(local, null)).rejects.toThrow();
});
