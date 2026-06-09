import { createHmac, timingSafeEqual } from 'crypto';
import { getConfig } from '../config/env.js';

type JwtPayload = {
  sub: string;
  email: string;
  exp: number;
};

function base64UrlEncode(value: string): string {
  return Buffer.from(value).toString('base64url');
}

function base64UrlDecode(value: string): string {
  return Buffer.from(value, 'base64url').toString('utf8');
}

function sign(data: string): string {
  return createHmac('sha256', getConfig().AUTH_JWT_SECRET).update(data).digest('base64url');
}

export function createAuthToken(userId: string, email: string, ttlSeconds = 60 * 60 * 24 * 30): string {
  const payload: JwtPayload = {
    sub: userId,
    email,
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  const body = base64UrlEncode(JSON.stringify(payload));
  const signature = sign(body);
  return `${body}.${signature}`;
}

export function verifyAuthToken(token: string): JwtPayload {
  const [body, signature] = token.split('.');
  if (!body || !signature) {
    throw new Error('Invalid token format');
  }

  const expected = sign(body);
  const valid =
    expected.length === signature.length &&
    timingSafeEqual(Buffer.from(expected), Buffer.from(signature));

  if (!valid) {
    throw new Error('Invalid token signature');
  }

  const payload = JSON.parse(base64UrlDecode(body)) as JwtPayload;
  if (payload.exp < Math.floor(Date.now() / 1000)) {
    throw new Error('Token expired');
  }

  return payload;
}

export type { JwtPayload };
