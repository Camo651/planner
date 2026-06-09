import { config as loadDotenv } from 'dotenv';
import { existsSync } from 'fs';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';
import { z } from 'zod';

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

export const envSchema = z.object({
  PLANNER_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_URL: z.string().url().default('http://localhost'),
  API_PORT: z.coerce.number().default(3001),
  PUBLIC_WEBHOOK_BASE_URL: z.string().url(),
  FRONTEND_URL: z.string().url().default('http://localhost:8080'),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  AUTH_JWT_SECRET: z.string().min(16),
  ANTHROPIC_API_KEY: z.string().optional(),
  ANTHROPIC_MODEL: z.string().default('claude-sonnet-4-20250514'),
  LINEAR_CLIENT_ID: z.string().optional(),
  LINEAR_CLIENT_SECRET: z.string().optional(),
  LINEAR_WEBHOOK_SECRET: z.string().optional(),
  MICROSOFT_CLIENT_ID: z.string().optional(),
  MICROSOFT_CLIENT_SECRET: z.string().optional(),
  MICROSOFT_TENANT: z
    .string()
    .default('consumers')
    .describe('Azure tenant: consumers | organizations | common (must match app registration)'),
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  TOKEN_ENCRYPTION_KEY: z.string().min(32),
  WORKER_CONCURRENCY: z.coerce.number().default(5),
  POLICY_DEBOUNCE_MS: z.coerce.number().default(10000),
});

export type EnvConfig = z.infer<typeof envSchema>;

let cachedConfig: EnvConfig | null = null;

export function getConfig(): EnvConfig {
  if (!cachedConfig) {
    const parsed = envSchema.safeParse(process.env);
    if (!parsed.success) {
      throw new Error(`Invalid environment configuration: ${parsed.error.message}`);
    }
    cachedConfig = parsed.data;
  }
  return cachedConfig;
}

export function resetConfigForTests(): void {
  cachedConfig = null;
}

export function getRepoRoot(): string {
  return repoRoot;
}

export function isPublicWebhookHttps(): boolean {
  return getConfig().PUBLIC_WEBHOOK_BASE_URL.startsWith('https://');
}
