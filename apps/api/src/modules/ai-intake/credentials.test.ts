import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from '../../config/env';
import {
  applyDefaultAiSettings, clearUserAiSettings, getAiSettingsView, resolveAiConfig, resolveAiConfigForUser,
  resolveIntakeAiConfigForUser, saveAiSettings, seedDefaultAiSettings,
} from './settings';
import { testAiConnection } from './testConnection';

const query = vi.hoisted(() => vi.fn());
vi.mock('../../db/pool', () => ({ pool: { query } }));
vi.mock('../../config/env', () => ({
  env: {
    AI_PROVIDER: 'openai', AI_REVIEW_API_KEY: 'fallback-synthetic-key',
    AI_REVIEW_BASE_URL: 'https://fallback.example/v1', AI_REVIEW_MODEL: 'fallback',
    AI_REVIEW_TIMEOUT_MS: 30000, AI_INTAKE_MODEL: '', AI_ANTHROPIC_VERSION: '2023-06-01',
    AI_USER_DEFAULT_PROVIDER: 'openai', AI_USER_DEFAULT_API_KEY: 'default-synthetic-key',
    AI_USER_DEFAULT_BASE_URL: 'https://default.example/v1',
    AI_USER_DEFAULT_MODEL: 'review', AI_USER_DEFAULT_INTAKE_MODEL: 'fast',
  },
}));

const userId = 7;
const personal = {
  provider: 'openai', baseUrl: 'https://personal.example/v1', model: 'personal',
  intakeModel: 'light', apiKey: 'personal-synthetic-key', timeoutMs: 60000,
};
const request = vi.fn();
let row: string | null;

beforeEach(() => {
  row = null;
  query.mockReset().mockImplementation(async (sql: string, params: unknown[]) => {
    if (sql.includes('weekly_review_snapshots')) return [[]];
    if (sql.startsWith('SELECT value')) return [row ? [{ value: row }] : []];
    if (sql.startsWith('INSERT')) row = String(params[2]);
    else if (sql.startsWith('DELETE')) row = null;
    else throw new Error('Unexpected SQL');
    return [[]];
  });
  request.mockReset().mockImplementation(async () => Response.json({ choices: [{ message: { content: 'OK' } }] }));
  vi.stubGlobal('fetch', request);
});

afterEach(() => {
  vi.unstubAllGlobals();
  env.AI_USER_DEFAULT_API_KEY = 'default-synthetic-key';
});

describe('server-managed AI credentials', () => {
  it('stores only a reference on signup and uses the live key for both models', async () => {
    expect(await seedDefaultAiSettings(userId)).toBe(true);
    expect(JSON.parse(row!)).toEqual({ useServerDefault: true });
    expect(JSON.stringify(query.mock.calls)).not.toContain(env.AI_USER_DEFAULT_API_KEY);
    env.AI_USER_DEFAULT_API_KEY = 'rotated-synthetic-key';
    expect(await resolveAiConfigForUser(userId)).toMatchObject({
      source: 'server', apiKey: env.AI_USER_DEFAULT_API_KEY, model: 'review',
    });
    expect(await resolveIntakeAiConfigForUser(userId)).toMatchObject({ source: 'server', model: 'fast' });
    expect(await getAiSettingsView(userId)).toMatchObject({
      apiKeyConfigured: true, apiKeyPreview: null, effectiveSource: 'server', effectiveIntakeModel: 'fast',
    });
  });

  it('previews defaults without exposing a key or overwriting a personal configuration', async () => {
    row = JSON.stringify(personal);
    const preview = await applyDefaultAiSettings(userId);
    expect(preview).not.toHaveProperty('apiKey');
    expect(preview?.serverPreset).toMatchObject({ model: 'review', intakeModel: 'fast' });
    expect(preview?.serverPreset).not.toHaveProperty('apiKey');
    expect(JSON.stringify(preview)).not.toContain(env.AI_USER_DEFAULT_API_KEY);
    expect(preview).toMatchObject({ apiKeyPreview: null, model: 'review', effectiveSource: 'server' });
    expect(row).toBe(JSON.stringify(personal));
    env.AI_USER_DEFAULT_API_KEY = '';
    expect(await applyDefaultAiSettings(userId)).toBeNull();
    expect(await seedDefaultAiSettings(userId)).toBe(false);
    expect(row).toBe(JSON.stringify(personal));
  });

  it('binds legacy copies to the trusted endpoint even when stored settings point elsewhere', async () => {
    const legacy = { ...personal, provider: 'openai' as const, apiKey: env.AI_USER_DEFAULT_API_KEY };
    row = JSON.stringify(legacy);
    expect(resolveAiConfig(legacy)).toMatchObject({ source: 'server', baseUrl: env.AI_USER_DEFAULT_BASE_URL });
    const view = await getAiSettingsView(userId);
    expect(view).toMatchObject({
      baseUrl: env.AI_USER_DEFAULT_BASE_URL, effectiveSource: 'server', apiKeyPreview: null,
      model: personal.model, effectiveIntakeModel: personal.intakeModel, timeoutMs: personal.timeoutMs,
    });
    expect(await testAiConnection(userId)).toMatchObject({ source: 'server' });
    expect(request.mock.calls[0][0]).toBe('https://default.example/v1/chat/completions');
    await saveAiSettings(userId, { ...view, apiKey: '' });
    expect(row).not.toContain(env.AI_USER_DEFAULT_API_KEY);
  });

  it('uses the fallback endpoint for an older copy of the fallback key', async () => {
    const legacy = { ...personal, provider: 'openai' as const, apiKey: env.AI_REVIEW_API_KEY };
    row = JSON.stringify(legacy);
    expect(resolveAiConfig(legacy)).toMatchObject({ source: 'server', baseUrl: env.AI_REVIEW_BASE_URL });
    expect(await getAiSettingsView(userId)).toMatchObject({ apiKeyPreview: null, effectiveSource: 'server' });
    await expect(testAiConnection(userId, { ...personal, apiKey: '' })).rejects.toMatchObject({ status: 400 });
    expect(request).not.toHaveBeenCalled();
  });

  it('tests a default draft without writing, then persists the selection only on save', async () => {
    row = JSON.stringify(personal);
    const draft = { ...await applyDefaultAiSettings(userId), useServerDefault: true, apiKey: '', intakeModel: 'faster' };
    expect(await testAiConnection(userId, { ...draft, testTarget: 'intake' })).toMatchObject({
      model: 'faster', source: 'server',
    });
    expect(row).toBe(JSON.stringify(personal));
    expect(await saveAiSettings(userId, draft)).toMatchObject({
      effectiveSource: 'server', effectiveIntakeModel: 'faster', apiKeyPreview: null,
    });
    expect(row).not.toContain(env.AI_USER_DEFAULT_API_KEY);
    expect(row).not.toContain(personal.apiKey);
  });

  it('does not return provider diagnostics as a shared connection preview', async () => {
    await seedDefaultAiSettings(userId);
    request.mockResolvedValueOnce(Response.json({
      choices: [{ message: { content: 'OK (authenticated as default-…-key)' } }],
    }));
    const result = await testAiConnection(userId);
    expect(result.preview).not.toContain('default-');
  });

  it('does not disclose even fragments of the fallback key after clearing settings', async () => {
    row = JSON.stringify(personal);
    expect(await clearUserAiSettings(userId)).toMatchObject({
      apiKeyConfigured: true, apiKeyPreview: null, effectiveSource: 'server', model: 'fallback',
    });
  });

  it('rejects resubmission of server keys as personal credentials', async () => {
    for (const apiKey of [env.AI_USER_DEFAULT_API_KEY, env.AI_REVIEW_API_KEY]) {
      await expect(saveAiSettings(userId, { ...personal, apiKey })).rejects.toMatchObject({ status: 400 });
      await expect(testAiConnection(userId, { ...personal, apiKey })).rejects.toMatchObject({ status: 400 });
    }
    expect(request).not.toHaveBeenCalled();
    expect(row).toBeNull();
  });
});

describe('credential destination binding', () => {
  it.each([
    { baseUrl: 'https://other.example/v1' }, { baseUrl: 'https://personal.example:8443/v1' },
    { baseUrl: 'http://personal.example/v1' }, { baseUrl: 'https://personal.example/v2' },
    { provider: 'anthropic' },
  ])('requires a new key after a change to %j', async (change) => {
    row = JSON.stringify(personal);
    const draft = { ...personal, ...change, apiKey: ' ' };
    await expect(testAiConnection(userId, draft)).rejects.toMatchObject({ status: 400 });
    await expect(saveAiSettings(userId, draft)).rejects.toMatchObject({ status: 400 });
    expect(row).toBe(JSON.stringify(personal));
    expect(request).not.toHaveBeenCalled();
  });

  it('does not accept a different endpoint for a server-managed draft', async () => {
    await seedDefaultAiSettings(userId);
    const before = row;
    const draft = { ...personal, apiKey: '', useServerDefault: true };
    await expect(testAiConnection(userId, draft)).rejects.toMatchObject({ status: 400 });
    await expect(saveAiSettings(userId, draft)).rejects.toMatchObject({ status: 400 });
    expect(row).toBe(before);
    expect(request).not.toHaveBeenCalled();
  });

  it('preserves a key for the same endpoint and allows a different key at a new endpoint', async () => {
    row = JSON.stringify(personal);
    const draft = { ...personal, baseUrl: personal.baseUrl + '/', model: 'new', apiKey: '' };
    expect(await testAiConnection(userId, draft)).toMatchObject({ model: 'new', source: 'user' });
    expect(request.mock.calls[0][1].headers.Authorization).toBe('Bearer ' + personal.apiKey);
    expect(await saveAiSettings(userId, draft)).toMatchObject({ apiKeyPreview: 'pers…-key', model: 'new' });
    expect(JSON.parse(row!).apiKey).toBe(personal.apiKey);
    const replacement = { ...draft, baseUrl: 'https://new.example', apiKey: 'new-synthetic-key' };
    await saveAiSettings(userId, replacement);
    expect(await resolveAiConfigForUser(userId)).toMatchObject({
      source: 'user', baseUrl: replacement.baseUrl, apiKey: replacement.apiKey, model: replacement.model,
    });
  });
});
