import { afterEach, describe, expect, it, vi } from 'vitest';
import { chatComplete, extractJsonObject, repairTruncatedJson, stripModelArtifacts } from './llm';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('stripModelArtifacts', () => {
  it('removes MiniMax thinking blocks before JSON parse', () => {
    const tag = `${'redacted'}_${'thinking'}`;
    const raw = `<${tag}>planning...</${tag}>
{"items":[{"name":"开会","type":"todo","time":"15:00"}]}`;
    expect(stripModelArtifacts(raw)).toBe(
      '{"items":[{"name":"开会","type":"todo","time":"15:00"}]}',
    );
  });
});

describe('extractJsonObject', () => {
  it('extracts JSON after Flash model reasoning preamble', () => {
    const raw = '我们分析用户输入。今天是2026-07-03，用户说「明天」…\n{"items":[{"name":"学习","type":"todo","time":"09:00"}],"discarded":[]}';
    expect(extractJsonObject(raw)).toBe('{"items":[{"name":"学习","type":"todo","time":"09:00"}],"discarded":[]}');
  });
});

describe('repairTruncatedJson', () => {
  it('closes JSON truncated mid-field', () => {
    const raw = '{"items":[{"name":"抢今日选修课","type":"todo","time":"10:00"},{"name":"打CS","type":"todo","time":"09:00","note":"连续5小时"}],"discarded":[]';
    const repaired = repairTruncatedJson(raw);
    expect(repaired).toBeTruthy();
    const parsed = JSON.parse(repaired!) as { items: unknown[] };
    expect(parsed.items.length).toBeGreaterThanOrEqual(1);
  });
});

describe('chatComplete timeout boundary', () => {
  it('aborts an unfinished provider request at the requested hard timeout', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      });
    })));

    const request = chatComplete({
      provider: 'openai',
      baseUrl: 'https://provider.example/v1',
      model: 'safe-model',
      apiKey: 'test-key',
      timeoutMs: 30_000,
      anthropicVersion: '2023-06-01',
      source: 'user',
    }, {
      system: 'test',
      user: 'test',
      timeoutMs: 60_000,
    });

    const assertion = expect(request).rejects.toMatchObject({ status: 504 });
    await vi.advanceTimersByTimeAsync(60_000);
    await assertion;
  });
});

describe.each(['openai', 'anthropic'] as const)('%s credential handling', (provider) => {
  const config = {
    provider, baseUrl: 'https://api.example/v1', model: 'model', timeoutMs: 30000,
    apiKey: 'synthetic-provider-key', source: 'server' as const, anthropicVersion: '2023-06-01',
  };
  const request = { system: 'test', user: 'ping' };

  it('blocks redirects and removes a reflected credential from model output', async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({
      choices: [{ message: { content: config.apiKey } }],
      content: [{ type: 'text', text: config.apiKey }],
    }));
    vi.stubGlobal('fetch', fetch);
    const result = await chatComplete(config, request);
    expect(result.text).not.toContain(config.apiKey);
    expect(fetch.mock.calls[0][1].redirect).toBe('error');
  });

  it('does not relay server credential errors verbatim', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({
      error: { message: 'Rejected ' + config.apiKey },
    }, { status: 401 })));
    await expect(chatComplete(config, request)).rejects.toMatchObject({
      status: 502, message: expect.not.stringContaining(config.apiKey),
    });
  });
});
