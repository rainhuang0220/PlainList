import { describe, expect, it, vi } from 'vitest';
import { generateAiIntake } from './service';
import { chatComplete } from '../ai-shared/llm';

vi.mock('./settings', () => ({
  assertAiConfigured: () => ({}), resolveAiConfigForUser: async () => ({}),
  resolveIntakeAiConfigForUser: async () => ({}), resolveIntakeTimeout: () => 1000,
}));
vi.mock('../user-profile/service', () => ({ loadEnabledProfileTraitsForIntake: async () => [] }));
vi.mock('../ai-shared/llm', () => ({
  aiProviderConfigured: () => true,
  extractJsonObject: (s: string) => s,
  stripModelArtifacts: (s: string) => s,
  repairTruncatedJson: (s: string) => s,
  chatComplete: vi.fn(async () => ({
    model: 'fake',
    text: JSON.stringify({
      items: [{ name: '散步', time: '09:00', type: 'todo' }],
      directives: { clearTodayTodos: true, matchedText: '模型虚构的删除指令' },
    }),
  })),
}));

const parse = (text: string) => generateAiIntake({ id: 5, username: 'test', isAdmin: false }, { text });

describe('AI intake suggestions', () => {
  it.each(['今天清理书桌', '不要清空今天的任务，只加散步', '删除任务 A', '今天清理', '重排今日计划',
    '清空今天的任务吗？', '清空今天的任务，算了不要删', '清空明天的任务', '只加散步', '清空今天的任务，除了上课', '清空今日计划，留下散步'])(
    'never offers clearing for ambiguous, negated or hallucinated intent — %s', async text => {
      expect((await parse(text)).directives?.clearTodayTodos).not.toBe(true);
    },
  );

  it.each(['清空今日任务', '把今天的所有任务清空', '清空今天所有任务，再加散步'])(
    'shows only the user’s own explicit command — %s', async text => {
      expect((await parse(text)).directives).toMatchObject({ clearTodayTodos: true, matchedText: text.split('，')[0] });
    },
  );
});

describe('intake parsing failures', () => {
  it.each([
    ['PRIVATE_RAW_TEXT', 'AI_INTAKE_INVALID_JSON'],
    ['{"PRIVATE_RAW_TEXT":true}', 'AI_INTAKE_EMPTY'],
  ])('keeps provider output and input out of logs and HTTP errors', async (text, code) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const result = { text, model: 'PRIVATE_MODEL' } as Awaited<ReturnType<typeof chatComplete>>;
      vi.mocked(chatComplete).mockResolvedValueOnce(result);
      if (code === 'AI_INTAKE_INVALID_JSON') vi.mocked(chatComplete).mockResolvedValueOnce(result);
      const error = await parse('今天记录 PRIVATE_INPUT').catch(err => err);
      expect(error).toMatchObject({ status: 502, message: expect.stringContaining(code) });
      expect(JSON.stringify([warn.mock.calls, log.mock.calls, error.message])).not.toContain('PRIVATE_');
    } finally {
      warn.mockRestore();
      log.mockRestore();
    }
  });

  it('does not suggest replacing tasks when a model row was dropped by validation', async () => {
    vi.mocked(chatComplete).mockResolvedValueOnce({
      model: 'fake', text: JSON.stringify({ items: [
        { name: '散步', type: 'todo', time: '11:00' },
        { name: '开会', type: 'todo', time: '29:00' },
      ] }),
    } as Awaited<ReturnType<typeof chatComplete>>);
    const result = await parse('清空今日任务，再加散步和开会');
    expect(result.items).toHaveLength(1);
    expect(result.directives?.clearTodayTodos).not.toBe(true);
  });
});
