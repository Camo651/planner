import { readFileSync, readdirSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import postgres from 'postgres';
import { getConfig } from '@planner/common';

const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), '../drizzle');

async function migrateUp(): Promise<void> {
  const sql = postgres(getConfig().DATABASE_URL, { max: 1 });

  await sql`
    CREATE TABLE IF NOT EXISTS drizzle_migrations (
      id SERIAL PRIMARY KEY,
      hash TEXT NOT NULL UNIQUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  const applied = await sql<{ hash: string }[]>`SELECT hash FROM drizzle_migrations`;
  const appliedHashes = new Set(applied.map((row) => row.hash));

  const files = readdirSync(migrationsDir)
    .filter((file) => file.endsWith('.sql'))
    .sort();

  for (const file of files) {
    if (appliedHashes.has(file)) {
      continue;
    }

    const content = readFileSync(join(migrationsDir, file), 'utf8');
    console.log(`Applying migration ${file}...`);
    await sql.unsafe(content);
    await sql`INSERT INTO drizzle_migrations (hash) VALUES (${file})`;
  }

  await sql.end();
  console.log('Migrations complete.');
}

const command = process.argv[2];
if (command === 'up') {
  migrateUp().catch((error) => {
    console.error(error);
    process.exit(1);
  });
} else {
  console.error('Usage: migrate.ts up');
  process.exit(1);
}
