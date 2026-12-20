import type { AiUserSettings, AiUserSettingsView } from '@plainlist/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import AiSettingsForm from './AiSettingsForm.vue';

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), del: vi.fn() }));
vi.mock('@/shared/api/useApi', () => ({ useApi: () => api }));
vi.mock('@/shared/i18n/useI18nStore', () => ({ useI18nStore: () => ({ t: (_key: string, fallback: string) => fallback }) }));
vi.mock('vue', async (importOriginal) => ({
  ...await importOriginal<typeof import('vue')>(),
  useSSRContext: () => ({}),
  onMounted: vi.fn(), onUnmounted: vi.fn(),
}));

const personal: AiUserSettingsView = {
  provider: 'openai', baseUrl: 'https://personal.example/v1', model: 'personal',
  intakeModel: '', effectiveIntakeModel: 'personal', timeoutMs: 30000,
  apiKeyConfigured: true, apiKeyPreview: 'pers…-key', effectiveSource: 'user',
  effectiveProvider: 'openai', effectiveModel: 'personal', effectiveHost: 'personal.example',
  lastSuccessfulProvider: null, lastSuccessfulModel: null,
};

function setupForm() {
  const component = AiSettingsForm as unknown as {
    setup: (props: object, context: { expose: () => void }) => {
      form: AiUserSettings;
      view: { value: AiUserSettingsView };
      saved: { value: boolean };
      applyView(view: AiUserSettingsView): void;
      applyQwenPreset(): void;
      applyServerDefault(): void;
      save(): Promise<void>;
      runConnectionTest(): Promise<void>;
    };
  };
  const state = component.setup({}, { expose() {} });
  state.applyView(personal);
  return state;
}

beforeEach(() => vi.resetAllMocks());

describe('AI settings draft', () => {
  it('quick fills Qwen locally without saving or sending an entered credential to a new endpoint', () => {
    const state = setupForm();
    state.form.apiKey = 'unsaved-synthetic-key';
    state.applyQwenPreset();
    expect(api.post).not.toHaveBeenCalled();
    expect(api.put).not.toHaveBeenCalled();
    expect(state.saved.value).toBe(false);
    expect(state.form).toMatchObject({ apiKey: '', model: 'qwen3.7-plus', timeoutMs: 60000 });
    expect(state.view.value).toEqual(personal);
  });

  it('keeps the typed key for model edits but clears it on a protocol or endpoint change', () => {
    const { form } = setupForm();
    form.apiKey = 'typed-key';
    form.model = 'updated';
    expect(form.apiKey).toBe('typed-key');
    form.provider = 'anthropic';
    expect(form.apiKey).toBe('');
    form.apiKey = 'typed-again';
    form.baseUrl = 'https://other.example';
    expect(form.apiKey).toBe('');
  });

  it('previews server settings separately from saved state, then tests and saves without a secret', async () => {
    const state = setupForm();
    const preview = {
      ...personal, baseUrl: 'https://default.example/v1', model: 'default',
      effectiveSource: 'server', apiKeyPreview: null,
    };
    const saved = {
      ...personal,
      serverPreset: {
        provider: preview.provider, baseUrl: preview.baseUrl, model: preview.model,
        intakeModel: preview.intakeModel, timeoutMs: preview.timeoutMs,
      },
    };
    state.applyView(saved);
    api.post.mockResolvedValueOnce({ source: 'server', model: 'default', latencyMs: 3 });
    api.put.mockResolvedValue(preview);
    state.applyServerDefault();
    expect(api.post).not.toHaveBeenCalled();
    expect(state.view.value).toEqual(saved);
    expect(state.saved.value).toBe(false);
    expect(api.put).not.toHaveBeenCalled();
    await state.runConnectionTest();
    const draft = expect.objectContaining({ apiKey: '', useServerDefault: true, model: 'default' });
    expect(api.post).toHaveBeenLastCalledWith('/ai-intake/settings/test', draft);
    await state.save();
    expect(api.put).toHaveBeenCalledWith('/ai-intake/settings', draft);
    expect(state.saved.value).toBe(true);
    expect(state.view.value).toEqual(preview);
  });
});
