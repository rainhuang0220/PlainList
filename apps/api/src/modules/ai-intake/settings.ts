import type { AiProvider, AiUserSettings, AiUserSettingsView } from '@plainlist/shared';
import { USER_SETTING_KEYS, aiUserSettingsSchema } from '@plainlist/shared';
import { z } from 'zod';
import { env } from '../../config/env';
import { pool } from '../../db/pool';

function serviceError(status: number, message: string): Error & { status: number } {
  return Object.assign(new Error(message), { status });
}

async function getUserSetting(userId: number, keyName: string): Promise<string | null> {
  const [rows] = await pool.query('SELECT value FROM user_settings WHERE user_id = ? AND key_name = ?', [userId, keyName]);
  if (!Array.isArray(rows) || rows.length === 0) {
    return null;
  }

  return String((rows[0] as { value: string }).value);
}

export async function setUserSetting(userId: number, keyName: string, value: string): Promise<void> {
  await pool.query(
    `INSERT INTO user_settings (user_id, key_name, value) VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE value = VALUES(value)`,
    [userId, keyName, value],
  );
}

type StoredAiSettings = AiUserSettings & { useServerDefault?: boolean };

export const aiSettingsDraftSchema = aiUserSettingsSchema.extend({
  useServerDefault: z.boolean().optional(),
});

const overrideSchema = aiUserSettingsSchema.pick({
  model: true, intakeModel: true, timeoutMs: true,
});

/** Server presets never contain a credential or accept a client-supplied endpoint. */
function serverPreset(): AiUserSettingsView['serverPreset'] {
  if (isPlaceholderKey(env.AI_USER_DEFAULT_API_KEY)) return undefined;
  const provider = env.AI_USER_DEFAULT_PROVIDER.trim() === 'anthropic' ? 'anthropic' : 'openai';
  return {
    provider,
    baseUrl: env.AI_USER_DEFAULT_BASE_URL.trim() || env.AI_REVIEW_BASE_URL,
    model: env.AI_USER_DEFAULT_MODEL.trim() || env.AI_REVIEW_MODEL,
    intakeModel: env.AI_USER_DEFAULT_INTAKE_MODEL.trim(),
    timeoutMs: env.AI_REVIEW_TIMEOUT_MS,
    anthropicVersion: provider === 'anthropic' ? env.AI_ANTHROPIC_VERSION : undefined,
  };
}

export function getDefaultAiSettings(): StoredAiSettings | null {
  const preset = serverPreset();
  return preset ? { ...preset, useServerDefault: true, apiKey: '' } : null;
}

export async function seedDefaultAiSettings(userId: number): Promise<boolean> {
  if (!getDefaultAiSettings()) return false;
  await setUserSetting(userId, USER_SETTING_KEYS.aiSettings, JSON.stringify({ useServerDefault: true }));
  return true;
}

/** Kept for older clients. Applying a preset only previews the draft until PUT /settings. */
export async function applyDefaultAiSettings(userId: number): Promise<AiUserSettingsView | null> {
  const defaults = getDefaultAiSettings();
  return defaults ? settingsView(userId, defaults) : null;
}

function isPlaceholderKey(key: string): boolean {
  const trimmed = key.trim();
  return !trimmed || trimmed === 'your-api-key';
}

function serverKeySource(key: string): 'preset' | 'fallback' | null {
  if (isPlaceholderKey(key)) return null;
  if (key === env.AI_USER_DEFAULT_API_KEY.trim()) return 'preset';
  if (key === env.AI_REVIEW_API_KEY.trim()) return 'fallback';
  return null;
}

export interface ResolvedAiConfig {
  provider: AiProvider;
  baseUrl: string;
  model: string;
  apiKey: string;
  timeoutMs: number;
  anthropicVersion: string;
  source: 'user' | 'server' | 'none';
}

function publicHost(baseUrl: string | null | undefined): string | null {
  if (!baseUrl) return null;
  try {
    return new URL(baseUrl).host || null;
  } catch {
    return null;
  }
}

async function lastSuccessfulReviewRuntime(userId: number) {
  const [rows] = await pool.query(
    `SELECT provider, model FROM weekly_review_snapshots
     WHERE user_id = ? AND status = 'ready' AND model IS NOT NULL
     ORDER BY generated_at DESC LIMIT 1`,
    [userId],
  );
  const row = Array.isArray(rows) ? rows[0] as { provider?: string; model?: string } : null;
  return {
    lastSuccessfulProvider: row?.provider ? String(row.provider) : null,
    lastSuccessfulModel: row?.model ? String(row.model) : null,
  };
}

function maskApiKey(key: string): string | null {
  const trimmed = key.trim();
  if (!trimmed || isPlaceholderKey(trimmed)) {
    return null;
  }

  if (trimmed.length <= 8) {
    return '****';
  }

  return `${trimmed.slice(0, 4)}…${trimmed.slice(-4)}`;
}

function serverEnvConfig(): ResolvedAiConfig | null {
  const apiKey = env.AI_REVIEW_API_KEY.trim();
  if (isPlaceholderKey(apiKey)) {
    return null;
  }

  return {
    provider: env.AI_PROVIDER,
    baseUrl: env.AI_REVIEW_BASE_URL,
    model: env.AI_REVIEW_MODEL,
    apiKey,
    timeoutMs: env.AI_REVIEW_TIMEOUT_MS,
    anthropicVersion: env.AI_ANTHROPIC_VERSION,
    source: 'server',
  };
}

export async function loadUserAiSettings(userId: number): Promise<StoredAiSettings | null> {
  const raw = await getUserSetting(userId, USER_SETTING_KEYS.aiSettings);
  if (!raw) return null;

  try {
    const stored = JSON.parse(raw);
    // Protect pre-migration installations too. Never trust an old copy's endpoint.
    const key = typeof stored?.apiKey === 'string' ? stored.apiKey.trim() : '';
    const source = serverKeySource(key);
    if (stored?.useServerDefault === true || source === 'preset') {
      const defaults = getDefaultAiSettings();
      if (!defaults) return null;
      const overrides = overrideSchema.safeParse({ ...defaults, ...stored });
      return overrides.success ? { ...defaults, ...overrides.data } : defaults;
    }
    if (source === 'fallback' || (stored?.useServerDefault === false && !key)) return null;
    return aiUserSettingsSchema.parse(stored);
  } catch {
    return null;
  }
}

export function resolveAiConfig(userSettings: StoredAiSettings | null): ResolvedAiConfig | null {
  const userKey = userSettings?.apiKey?.trim() ?? '';
  const source = serverKeySource(userKey);
  if (source === 'fallback') return serverEnvConfig();
  if (userSettings && (userSettings.useServerDefault || source === 'preset')) {
    const defaults = getDefaultAiSettings();
    if (!defaults) return serverEnvConfig();
    return {
      provider: defaults.provider,
      baseUrl: defaults.baseUrl,
      model: userSettings.model,
      timeoutMs: userSettings.timeoutMs,
      apiKey: env.AI_USER_DEFAULT_API_KEY.trim(),
      anthropicVersion: env.AI_ANTHROPIC_VERSION,
      source: 'server',
    };
  }

  if (userSettings && !isPlaceholderKey(userKey)) {
    return {
      provider: userSettings.provider,
      baseUrl: userSettings.baseUrl,
      model: userSettings.model,
      apiKey: userKey,
      timeoutMs: userSettings.timeoutMs,
      anthropicVersion: userSettings.anthropicVersion ?? env.AI_ANTHROPIC_VERSION,
      source: 'user',
    };
  }

  return serverEnvConfig();
}

export function aiConfigIsReady(config: ResolvedAiConfig | null): config is ResolvedAiConfig {
  return Boolean(config && !isPlaceholderKey(config.apiKey));
}

export function resolveIntakeModel(
  userSettings: Pick<AiUserSettings, 'intakeModel'> | null,
  base: ResolvedAiConfig,
): string {
  const userIntake = userSettings?.intakeModel?.trim() ?? '';
  if (userIntake) {
    return userIntake;
  }

  const serverIntake = env.AI_INTAKE_MODEL.trim();
  if (serverIntake) {
    return serverIntake;
  }

  return base.model;
}

export function resolveIntakeAiConfig(
  userSettings: AiUserSettings | null,
  base: ResolvedAiConfig | null,
): ResolvedAiConfig | null {
  if (!base) {
    return null;
  }

  return {
    ...base,
    model: resolveIntakeModel(userSettings, base),
  };
}

async function settingsView(userId: number, stored: StoredAiSettings | null): Promise<AiUserSettingsView> {
  const effective = resolveAiConfig(stored);
  const last = await lastSuccessfulReviewRuntime(userId);
  return {
    serverPreset: serverPreset(),
    provider: stored?.provider ?? env.AI_PROVIDER,
    baseUrl: stored?.baseUrl ?? env.AI_REVIEW_BASE_URL,
    model: stored?.model ?? env.AI_REVIEW_MODEL,
    intakeModel: stored?.intakeModel?.trim() ?? '',
    effectiveIntakeModel: effective
      ? resolveIntakeModel(stored, effective)
      : (env.AI_INTAKE_MODEL.trim() || env.AI_REVIEW_MODEL),
    timeoutMs: stored?.timeoutMs ?? env.AI_REVIEW_TIMEOUT_MS,
    anthropicVersion: stored ? stored.anthropicVersion : env.AI_ANTHROPIC_VERSION,
    apiKeyConfigured: Boolean(effective),
    apiKeyPreview: effective?.source === 'user' ? maskApiKey(effective.apiKey) : null,
    effectiveSource: effective?.source ?? 'none',
    effectiveProvider: effective?.provider ?? null,
    effectiveModel: effective?.model ?? null,
    effectiveHost: publicHost(effective?.baseUrl),
    ...last,
  };
}

export async function getAiSettingsView(userId: number): Promise<AiUserSettingsView> {
  return settingsView(userId, await loadUserAiSettings(userId));
}

/** Test and save must bind retained credentials to exactly the same destination. */
export function resolveAiDraft(
  incoming: z.output<typeof aiSettingsDraftSchema>,
  existing: StoredAiSettings | null,
): StoredAiSettings {
  const { useServerDefault, ...fields } = incoming;
  const apiKey = fields.apiKey.trim();
  const draft = { ...fields, apiKey, intakeModel: fields.intakeModel.trim() };
  if (apiKey) {
    if (serverKeySource(apiKey)) {
      throw serviceError(400, '请使用个人 API Key，或选择服务端预设。');
    }
    return draft;
  }

  const defaults = (useServerDefault || existing?.useServerDefault) ? getDefaultAiSettings() : null;
  if (useServerDefault && !defaults) {
    throw serviceError(503, '服务端未配置 AI 预设。');
  }
  const bound = defaults ?? resolveAiConfig(existing);
  if (bound && (bound.provider !== fields.provider
    || bound.baseUrl.replace(/\/+$/, '') !== fields.baseUrl.replace(/\/+$/, ''))) {
    throw serviceError(400, '更换协议或接口地址后，请重新输入 API Key。');
  }
  if (defaults) {
    return { ...defaults, model: draft.model, intakeModel: draft.intakeModel, timeoutMs: draft.timeoutMs };
  }
  return { ...draft, apiKey: existing?.apiKey ?? '' };
}

export async function saveAiSettings(userId: number, payload: unknown): Promise<AiUserSettingsView> {
  const incoming = aiSettingsDraftSchema.parse(payload);
  const next = resolveAiDraft(incoming, await loadUserAiSettings(userId));
  const defaults = next.useServerDefault ? getDefaultAiSettings() : null;
  const value = defaults ? {
    useServerDefault: true,
    model: next.model === defaults.model ? undefined : next.model,
    intakeModel: next.intakeModel === defaults.intakeModel ? undefined : next.intakeModel,
    timeoutMs: next.timeoutMs === defaults.timeoutMs ? undefined : next.timeoutMs,
  } : next;
  await setUserSetting(userId, USER_SETTING_KEYS.aiSettings, JSON.stringify(value));
  return settingsView(userId, next);
}

export async function clearUserAiSettings(userId: number): Promise<AiUserSettingsView> {
  await pool.query('DELETE FROM user_settings WHERE user_id = ? AND key_name = ?', [
    userId,
    USER_SETTING_KEYS.aiSettings,
  ]);
  return getAiSettingsView(userId);
}

export async function resolveAiConfigForUser(userId: number): Promise<ResolvedAiConfig | null> {
  const stored = await loadUserAiSettings(userId);
  return resolveAiConfig(stored);
}

export async function resolveIntakeAiConfigForUser(userId: number): Promise<ResolvedAiConfig | null> {
  const stored = await loadUserAiSettings(userId);
  return resolveIntakeAiConfig(stored, resolveAiConfig(stored));
}

export function assertAiConfigured(config: ResolvedAiConfig | null): ResolvedAiConfig {
  if (!aiConfigIsReady(config)) {
    throw serviceError(
      503,
      '未配置可用的大模型。请点击右上角用户名 → 用户设置 → AI 速记，填写 API Key；或由管理员在 apps/api/.env 配置服务端默认 Key。',
    );
  }

  return config;
}

/** AI 速记 prompt 长、输出多，至少等 3 分钟，避免连通测试通过但速记仍 504。 */
const AI_INTAKE_MIN_TIMEOUT_MS = 180_000;

export function resolveIntakeTimeout(configuredTimeoutMs: number): number {
  return Math.max(configuredTimeoutMs, AI_INTAKE_MIN_TIMEOUT_MS);
}
