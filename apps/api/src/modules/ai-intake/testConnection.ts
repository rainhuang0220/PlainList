import type { AiConnectionTestResult } from '@plainlist/shared';
import { z } from 'zod';
import { chatComplete, stripModelArtifacts } from '../ai-shared/llm';
import {
  aiSettingsDraftSchema,
  assertAiConfigured,
  loadUserAiSettings,
  resolveAiConfig,
  resolveAiDraft,
  resolveIntakeModel,
} from './settings';

const testPayloadSchema = aiSettingsDraftSchema.extend({
  testTarget: z.enum(['deep', 'intake']).optional().default('deep'),
});

export async function testAiConnection(userId: number, payload?: unknown): Promise<AiConnectionTestResult> {
  const existing = await loadUserAiSettings(userId);
  const incoming = payload == null ? null : testPayloadSchema.parse(payload);
  const settings = incoming ? resolveAiDraft(incoming, existing) : existing;
  const resolved = assertAiConfigured(resolveAiConfig(settings));
  const modelForTest = incoming?.testTarget === 'intake'
    ? resolveIntakeModel(settings, resolved)
    : resolved.model;
  const started = Date.now();
  const result = await chatComplete(
    { ...resolved, model: modelForTest },
    {
      system: 'You are a connectivity probe. Reply with exactly one word: OK',
      user: 'ping',
      temperature: 0,
      maxTokens: 128,
    },
  );

  const preview = stripModelArtifacts(result.text).slice(0, 120);
  return {
    ok: true,
    provider: result.provider,
    model: result.model,
    latencyMs: Date.now() - started,
    // Shared gateways may echo diagnostic metadata even on HTTP 200.
    preview: resolved.source === 'server' && preview !== 'OK' ? '' : preview,
    source: resolved.source === 'server' ? 'server' : 'user',
  };
}
