const PRODUCTION_API_ORIGIN = 'https://plainlist.space';
const ALLOWED_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);

function apiUrl(path) {
  if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//') || path.includes('\\') || path.includes('#')) {
    throw new Error('desktop API requests require a relative API path');
  }
  return `${PRODUCTION_API_ORIGIN}/api${path}`;
}

function requestHeaders(authorization) {
  const headers = { 'Content-Type': 'application/json' };
  if (authorization === undefined) return headers;
  if (typeof authorization !== 'string' || !/^Bearer [^\s]+$/.test(authorization)) {
    throw new Error('desktop API authorization is invalid');
  }
  return { ...headers, Authorization: authorization };
}

function createDesktopApiRequest(fetchImpl) {
  return async function request(payload, signal) {
    const method = payload?.method;
    if (!ALLOWED_METHODS.has(method)) {
      throw new Error('unsupported API method');
    }

    const body = payload.body === undefined ? undefined : JSON.stringify(payload.body);
    const response = await fetchImpl(apiUrl(payload.path), {
      method,
      headers: requestHeaders(payload.authorization),
      ...(signal ? { signal } : {}),
      ...(body === undefined ? {} : { body }),
    });
    return {
      status: response.status,
      statusText: response.statusText,
      body: await response.text(),
    };
  };
}

function apiDeadline({ path }) {
  return /^\/(ai-intake|user-profile\/analyze|reviews\/weekly-summary|chatgpt-activity\/reconcile)/.test(path) ? 180000 : 20000;
}

function createDesktopApiSession(fetchImpl, authenticate, deadline = apiDeadline) {
  const request = createDesktopApiRequest(fetchImpl);
  const pending = new Map();
  let latestAuth = null;

  return {
    async request(payload) {
      const id = payload?.requestId ?? Symbol();
      if (pending.has(id)) throw new Error('Duplicate desktop request');
      const controller = new AbortController();
      pending.set(id, controller);
      const timer = setTimeout(() => controller.abort(), deadline(payload || {}));
      const isMe = payload?.method === 'GET' && payload.path === '/auth/me';
      const isLogin = payload?.method === 'POST' && ['/auth/login', '/auth/register'].includes(payload.path);
      if (isLogin || isMe) {
        latestAuth = controller;
        authenticate(null);
      }
      try {
        const aborted = new Promise((_, reject) => controller.signal.addEventListener('abort',
          () => reject(new Error('Desktop request cancelled or timed out')), { once: true }));
        const result = await Promise.race([request(payload, controller.signal), aborted]);
        controller.signal.throwIfAborted();
        if (isLogin || isMe) {
          if (latestAuth !== controller) throw new Error('Desktop authentication superseded');
          if (result.status >= 200 && result.status < 300) {
            const body = JSON.parse(result.body);
            const token = isMe ? payload.authorization?.slice('Bearer '.length) : body.token;
            if (Number.isSafeInteger(body.userId) && body.userId > 0 && typeof token === 'string' && token) {
              authenticate({ userId: body.userId, token });
            }
          }
        }
        return result;
      } finally {
        clearTimeout(timer);
        pending.delete(id);
      }
    },
    cancel(id) { pending.get(id)?.abort(); },
    reset() {
      latestAuth = null;
      for (const controller of pending.values()) controller.abort();
      authenticate(null);
    },
  };
}

module.exports = { createDesktopApiRequest, createDesktopApiSession, PRODUCTION_API_ORIGIN };
