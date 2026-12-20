import { isAndroid, isNativePlatform } from '@/shared/platform';

export type DownloadRecommendation = 'macos' | 'android' | 'unknown';

export const CANONICAL_DOWNLOAD_URL = 'https://plainlist.space/download';

export function recommendPlatform(userAgent: string): DownloadRecommendation {
  const ua = userAgent || '';
  if (/Android/i.test(ua)) return 'android';
  if (/iPhone|iPad|iPod/i.test(ua)) return 'unknown';
  if (/Mac OS X|Macintosh/i.test(ua) && !/Mobile/i.test(ua)) return 'macos';
  return 'unknown';
}

export function isInstalledDesktopClient(): boolean {
  return Boolean((window as Window & { plainlistDesktop?: unknown }).plainlistDesktop);
}

export function isInstalledNativeClient(): boolean {
  return isNativePlatform();
}

export function productDownloadHref(input?: { desktop?: boolean; android?: boolean }): string {
  const desktop = input?.desktop ?? (typeof window !== 'undefined' && isInstalledDesktopClient());
  const android = input?.android ?? isAndroid();
  if (desktop) return `${CANONICAL_DOWNLOAD_URL}?client=desktop`;
  if (android) return `${CANONICAL_DOWNLOAD_URL}?client=android`;
  return isInstalledNativeClient() ? CANONICAL_DOWNLOAD_URL : '/download';
}
