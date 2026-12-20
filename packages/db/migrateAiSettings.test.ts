import { describe, expect, it, vi } from 'vitest';
import { migrateAiSettings } from './migrateAiSettings';
import { seedDemoAiSettings } from './seeds/001_demo';

describe('migrating copied AI credentials', () => {
  it('skips the data pass when no server key is configured', async () => {
    const query = vi.fn();
    await migrateAiSettings({ query }, { AI_USER_DEFAULT_API_KEY: ' ', AI_REVIEW_API_KEY: 'your-api-key' });
    expect(query).not.toHaveBeenCalled();
  });

  it('retains valid model and timeout choices but never a legacy destination', async () => {
    const preferences = { model: 'custom', intakeModel: 'light', timeoutMs: 90000 };
    const value = JSON.stringify({ ...preferences, apiKey: 'shared', baseUrl: 'https://old.example' });
    const query = vi.fn().mockResolvedValueOnce([[{ user_id: 8, value, revision: 'old' }]]).mockResolvedValue([[]]);
    await migrateAiSettings({ query }, { AI_USER_DEFAULT_API_KEY: 'shared' });
    expect(JSON.parse(query.mock.calls[1][1][0])).toEqual({ useServerDefault: true, ...preferences });
  });

  it('only updates matched, unchanged rows and never sends credentials in SQL parameters', async () => {
    const shared = 'synthetic-shared-key';
    const fallback = 'synthetic-fallback-key';
    const rows = [
      { user_id: 1, value: JSON.stringify({ apiKey: shared }), revision: 'one' },
      { user_id: 2, value: JSON.stringify({ apiKey: 'personal-key' }), revision: 'two' },
      { user_id: 3, value: 'malformed', revision: 'three' },
      { user_id: 4, value: JSON.stringify({ useServerDefault: true }), revision: 'four' },
      { user_id: 5, value: JSON.stringify({ apiKey: fallback }), revision: 'five' },
    ];
    const query = vi.fn().mockResolvedValueOnce([rows]).mockResolvedValue([[]]);
    await migrateAiSettings({ query }, { AI_USER_DEFAULT_API_KEY: shared, AI_REVIEW_API_KEY: fallback });
    const updates = query.mock.calls.filter(([sql]) => sql.startsWith('UPDATE'));
    expect(updates).toHaveLength(2);
    expect(updates[0][0]).toContain('SHA2(value, 256) = ?');
    expect(updates[0][1]).toEqual([JSON.stringify({ useServerDefault: true }), 1, 'ai_settings', 'one']);
    expect(updates[1][1]).toEqual([JSON.stringify({ useServerDefault: false }), 5, 'ai_settings', 'five']);
    expect(JSON.stringify(query.mock.calls)).not.toContain(shared);
    expect(JSON.stringify(query.mock.calls)).not.toContain(fallback);
  });
});

describe('demo AI settings', () => {
  it('uses a reference and only seeds accounts without an existing configuration', async () => {
    const query = vi.fn();
    vi.stubEnv('AI_USER_DEFAULT_API_KEY', 'demo-shared-key');
    try {
      await seedDemoAiSettings({ query }, 2);
      expect(query).toHaveBeenCalledWith(
        expect.stringContaining('INSERT IGNORE'), [2, 'ai_settings', JSON.stringify({ useServerDefault: true })],
      );
      expect(JSON.stringify(query.mock.calls)).not.toContain('demo-shared-key');
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
