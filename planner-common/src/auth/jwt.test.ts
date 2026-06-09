import { describe, expect, it } from 'vitest';
import { createAuthToken, verifyAuthToken } from '../auth/jwt.js';

describe('jwt auth', () => {
  it('creates and verifies tokens', () => {
    process.env.AUTH_JWT_SECRET = 'test-secret-key-minimum-length';
    process.env.PUBLIC_WEBHOOK_BASE_URL = 'http://localhost:3001';
    process.env.DATABASE_URL = 'postgresql://planner:planner@localhost:5432/planner';
    process.env.REDIS_URL = 'redis://localhost:6379';
    process.env.TOKEN_ENCRYPTION_KEY = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';

    const token = createAuthToken('00000000-0000-0000-0000-000000000001', 'test@example.com');
    const payload = verifyAuthToken(token);
    expect(payload.sub).toBe('00000000-0000-0000-0000-000000000001');
    expect(payload.email).toBe('test@example.com');
  });
});
