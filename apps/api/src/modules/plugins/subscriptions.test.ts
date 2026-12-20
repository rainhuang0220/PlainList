import { expect, it, vi } from 'vitest';
import { installMarketplacePlugin, uninstallMarketplacePlugin, getUserPlugins } from './marketplace.service';

const f = vi.hoisted(() => ({ install: vi.fn(), uninstall: vi.fn(), query: vi.fn() }));
vi.mock('./widgetRunner', () => ({ installWidget: f.install, uninstallWidget: f.uninstall }));
vi.mock('../../db/pool', () => ({ pool: { query: f.query } }));

it('two users can subscribe independently without starting or deleting shared widgets', async () => {
  const users = new Set<number>();
  const widget = { id: 'demo', category: 'widget', repo_url: 'https://example.invalid/demo', latest_version: '1' };
  f.query.mockImplementation(async (sql: string, [id]: [number]) => {
    if (sql.includes('SELECT p.*')) return [[widget]];
    if (sql.includes('INSERT INTO user_plugins')) users.add(id);
    else if (sql.includes('DELETE FROM user_plugins')) {
      expect(sql).toContain('WHERE user_id = ? AND plugin_id = ?');
      users.delete(id);
    } else if (sql.includes('FROM user_plugins')) return [users.has(id) ? [{ plugin_id: 'demo', enabled: 1 }] : []];
    else if (sql.includes('FROM plugin_versions')) return [[{ manifest: {sourcePath: 'demo'} }]];
    else expect(sql).toContain('download_count');
    return [{ affectedRows: 1 }];
  });
  await installMarketplacePlugin(1, 'demo');
  await installMarketplacePlugin(2, 'demo');
  await uninstallMarketplacePlugin(1, 'demo');
  expect(await getUserPlugins(1)).toEqual([]);
  expect(await getUserPlugins(2)).toMatchObject([{ pluginId: 'demo', enabled: true }]);
  expect(f.install).not.toHaveBeenCalled();
  expect(f.uninstall).not.toHaveBeenCalled();
});
