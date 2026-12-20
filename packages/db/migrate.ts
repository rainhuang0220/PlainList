import { migrateAiSettings } from './migrateAiSettings';
import { migrateSchema } from './migrationExecutor';
import { createPool, ensureDatabaseExists, loadDatabaseConfig } from './utils';

async function main(): Promise<void> {
  const config = loadDatabaseConfig();
  await ensureDatabaseExists(config);

  const pool = createPool(config);

  try {
    const connection = await pool.getConnection();
    try {
      await migrateSchema(connection);
    } finally {
      connection.release();
    }
    await migrateAiSettings(pool, process.env);
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  console.error('Database migration failed:', error);
  process.exit(1);
});
