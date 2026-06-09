import { config as loadDotenv } from 'dotenv';
import { existsSync } from 'fs';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';
import { defineConfig } from 'drizzle-kit';

function findRepoRoot(startDir: string): string {
  let current = resolve(startDir);
  while (current !== dirname(current)) {
    if (existsSync(join(current, 'package.json')) && existsSync(join(current, 'planner-common'))) {
      return current;
    }
    current = dirname(current);
  }
  return resolve(startDir, '../..');
}

const repoRoot = findRepoRoot(dirname(fileURLToPath(import.meta.url)));
loadDotenv({ path: join(repoRoot, '.env') });

export default defineConfig({
  schema: './src/schema/index.ts',
  out: './drizzle',
  dialect: 'postgresql',
  dbCredentials: {
    url: process.env.DATABASE_URL ?? 'postgresql://planner:planner@localhost:5432/planner',
  },
});
