import type { Request, Response, NextFunction } from 'express';
import { verifyAuthToken } from '@planner/common';

export type AuthedRequest = Request & { userId?: string; userEmail?: string };

export function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  const token = header?.startsWith('Bearer ') ? header.slice(7) : req.headers['x-auth-token'];

  if (!token || Array.isArray(token)) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  try {
    const payload = verifyAuthToken(token);
    req.userId = payload.sub;
    req.userEmail = payload.email;
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired token' });
  }
}

export function optionalAuth(req: AuthedRequest, _res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  const token = header?.startsWith('Bearer ') ? header.slice(7) : req.headers['x-auth-token'];
  if (token && !Array.isArray(token)) {
    try {
      const payload = verifyAuthToken(token);
      req.userId = payload.sub;
      req.userEmail = payload.email;
    } catch {
      // ignore invalid optional auth
    }
  }
  next();
}
