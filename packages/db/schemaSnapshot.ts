import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { renderSchema } from './migrationExecutor';

renderSchema().then(sql => writeFile(join(__dirname, 'schema.sql'), sql));
