import { resolveApiOrigin } from '@/shared/api/apiRouting';

declare const __API_BASE_URL__: string;

// Keep credential, username and raw database id out of the widget URL,
// HTTP requests, referrers and the local inference server's logs.
export async function focusFrameUrl(src: string, userId: number | null, server?: string) {
  if (!userId || !Number.isSafeInteger(userId) || userId < 1) throw new Error('请更新服务并重新登录后再打开 Focus Bay。');
  const api = server || resolveApiOrigin({
    configuredOrigin: typeof __API_BASE_URL__ === 'string' ? __API_BASE_URL__ : '',
    isNative: false, protocol: location.protocol,
  }) || location.origin;
  const url = new URL(src);
  const identity = JSON.stringify(['focus-bay/v2', api.replace(/\/+$/, ''), userId, url.origin, url.pathname]);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(identity));
  const scope = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
  url.hash = 'pl-scope=' + scope;
  return url.href;
}
