import { Capacitor } from '@capacitor/core';
import { useAuthStore } from '@/features/auth/model/useAuthStore';
import {
  apiRequestUrl,
  connectionErrorMessage,
  httpErrorMessage,
  resolveApiOrigin,
} from './apiRouting';

type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

interface DesktopApiResponse {
  status: number;
  statusText: string;
  body: string;
}

interface DesktopApiBridge {
  api?: {
    cancel?: (requestId: string) => Promise<void>;
    request: (payload: {
      requestId: string;
      method: HttpMethod;
      path: string;
      body?: unknown;
      authorization?: string;
    }) => Promise<DesktopApiResponse>;
  };
}

declare const __API_BASE_URL__: string;

function getApiBaseUrl(): string {
  return resolveApiOrigin({
    configuredOrigin: typeof __API_BASE_URL__ === 'string' ? __API_BASE_URL__ : '',
    isNative: Capacitor.isNativePlatform(),
    protocol: typeof window === 'undefined' ? '' : window.location.protocol,
  });
}

const API_BASE = getApiBaseUrl();
const DEFAULT_TIMEOUT_MS = 20_000;
const LONG_TIMEOUT_MS = 180_000;

function desktopApiBridge(): DesktopApiBridge['api'] | undefined {
  if (typeof window === 'undefined' || window.location.protocol !== 'file:') return undefined;
  return (window as Window & { plainlistDesktop?: DesktopApiBridge }).plainlistDesktop?.api;
}

function timeoutForPath(path: string): number {
  if (
    path.startsWith('/ai-intake')
    || path.startsWith('/user-profile/analyze')
    || path.startsWith('/reviews/weekly-summary')
    || path.startsWith('/chatgpt-activity/reconcile')
  ) {
    return LONG_TIMEOUT_MS;
  }
  return DEFAULT_TIMEOUT_MS;
}

function formatApiError(status: number, message: string, path: string): string {
  if (status === 503 && message.includes('未配置可用的大模型')) {
    return message;
  }

  if (status === 504) {
    return message || '大模型请求超时，请把超时调到 180000ms 以上（MiniMax-M3 较慢）并保存后重试。';
  }

  if (/aborted/i.test(message)) {
    return '请求已取消或超时。若在使用 MiniMax-M3，请将超时调至 180000ms 并保存后重试。';
  }

  if (status === 502) {
    if (message.includes('upstream failed')) {
      const detail = message.replace(/^openai upstream failed:\s*/i, '').replace(/^anthropic upstream failed:\s*/i, '');
      return `大模型接口错误：${detail}`;
    }
    if (message.includes('无法整理为日程') || message.includes('no items') || message.includes('JSON')) {
      return message;
    }
    return message || '大模型接口调用失败，请检查 API Key、Base URL 和模型名称。';
  }

  if (status === 500 && (message === 'Internal Server Error' || message.includes('Internal Server Error'))) {
    return '服务器暂时无响应（500）。请稍后重试；若持续失败，请检查服务是否在线。';
  }

  return httpErrorMessage(status, message, path);
}

export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly kind: 'http' | 'network' | 'timeout' | 'invalid') {
    super(message);
  }
}

function cancelled() {
  return new DOMException('请求已取消。', 'AbortError');
}

export function useApi() {
  // Keep the original Pinia instance even when a timer runs after a new login.
  const auth = useAuthStore();
  async function request<T>(method: HttpMethod, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    const session = auth.sessionSignal;
    const version = auth.sessionVersion;
    if (session.aborted || signal?.aborted) throw cancelled();
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (auth.token) headers.Authorization = `Bearer ${auth.token}`;

    const desktop = desktopApiBridge();
    const requestId = desktop ? crypto.randomUUID() : '';
    const controller = new AbortController();
    let timedOut = false;
    let rejectAbort!: (reason: Error) => void;
    const aborted = new Promise<never>((_, reject) => { rejectAbort = reject; });
    function abort() {
      if (controller.signal.aborted) return;
      controller.abort();
      rejectAbort(cancelled());
      void desktop?.cancel?.(requestId).catch(() => {});
    }
    const timer = setTimeout(() => {
      timedOut = true;
      abort();
    }, timeoutForPath(path));
    session.addEventListener('abort', abort, { once: true });
    signal?.addEventListener('abort', abort, { once: true });

    async function send() {
      if (desktop) {
        const result = await desktop.request({
          requestId, method, path, body, authorization: headers.Authorization,
        });
        return new Response(result.status === 204 ? null : result.body, {
          status: result.status, statusText: result.statusText,
        });
      }
      return fetch(apiRequestUrl(API_BASE, path), {
        method, headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
    }

    try {
      const response = await Promise.race([send(), aborted]).catch(() => {
        throw new ApiError(connectionErrorMessage(false), 0, 'network');
      });
      const result = response.status === 204 ? undefined : await Promise.race([
        response.ok ? response.json() : response.json().catch(() => ({})), aborted,
      ]);
      if (!response.ok) {
        const message = typeof result?.error === 'string' ? result.error : response.statusText;
        if (response.status === 401 && headers.Authorization && version === auth.sessionVersion
            && !controller.signal.aborted && !['/auth/login', '/auth/register'].includes(path)) {
          auth.expired = true;
        }
        throw new ApiError(formatApiError(response.status, message, path), response.status, 'http');
      }
      if (version !== auth.sessionVersion || controller.signal.aborted) throw cancelled();
      return result as T;
    } catch (error) {
      if (timedOut) throw new ApiError(connectionErrorMessage(true), 0, 'timeout');
      if (controller.signal.aborted || version !== auth.sessionVersion) throw cancelled();
      if (error instanceof ApiError) throw error;
      if (error instanceof SyntaxError) throw new ApiError('服务返回的数据格式异常，请重试。', 0, 'invalid');
      throw new ApiError(connectionErrorMessage(false), 0, 'network');
    } finally {
      clearTimeout(timer);
      session.removeEventListener('abort', abort);
      signal?.removeEventListener('abort', abort);
    }
  }

  return {
    get: <T>(path: string, signal?: AbortSignal) => request<T>('GET', path, undefined, signal),
    post: <T>(path: string, body?: unknown, signal?: AbortSignal) => request<T>('POST', path, body, signal),
    put: <T>(path: string, body?: unknown, signal?: AbortSignal) => request<T>('PUT', path, body, signal),
    patch: <T>(path: string, body?: unknown, signal?: AbortSignal) => request<T>('PATCH', path, body, signal),
    del: <T>(path: string, signal?: AbortSignal) => request<T>('DELETE', path, undefined, signal),
  };
}
