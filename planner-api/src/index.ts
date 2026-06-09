import express, { type Request, type Response, type NextFunction } from 'express';
import cors from 'cors';
import { existsSync } from 'fs';
import { join } from 'path';
import { getConfig, getRepoRoot } from '@planner/common';
import { requireAuth, optionalAuth } from './middleware/auth.js';
import { createAuthRouter } from './routes/auth.js';
import { createConnectionsRouter } from './routes/connections.js';
import { createOAuthCallbackRouter, createOAuthStartRouter } from './routes/oauth.js';
import { createAuditRouter, createWebhooksRouter } from './routes/webhooks.js';

const config = getConfig();
const frontendUrl = config.FRONTEND_URL;

const app = express();

app.use(
  cors({
    origin: [frontendUrl, 'http://localhost:8080', 'http://localhost:5173'],
    credentials: true,
  }),
);
app.use(
  express.json({
    verify: (req, _res, buf) => {
      (req as Request & { rawBody?: string }).rawBody = buf.toString('utf8');
    },
  }),
);

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', env: config.PLANNER_ENV });
});

app.use('/api/auth', createAuthRouter(frontendUrl));
app.get('/api/auth/me', requireAuth, async (req, res, next) => {
  try {
    const { UserRepository } = await import('@planner/db');
    const users = new UserRepository();
    const user = await users.findById((req as typeof req & { userId: string }).userId);
    res.json({ user });
  } catch (error) {
    next(error);
  }
});

app.use('/api/connections', requireAuth, createConnectionsRouter());
app.use('/api/audit', requireAuth, createAuditRouter());
app.use('/api/oauth', optionalAuth, createOAuthStartRouter());
app.use('/webhooks', createWebhooksRouter());
app.use('/oauth', createOAuthCallbackRouter(frontendUrl));

const uiDist = join(getRepoRoot(), 'planner-ui/dist');
if (existsSync(uiDist)) {
  app.use(express.static(uiDist));
  app.get(/^(?!\/api|\/webhooks|\/oauth|\/health).*/, (_req, res) => {
    res.sendFile(join(uiDist, 'index.html'));
  });
}

app.use((error: Error, _req: Request, res: Response, _next: NextFunction) => {
  console.error(error);
  res.status(500).json({ error: error.message });
});

const port = config.API_PORT;
const server = app.listen(port, () => {
  console.log(`Planner API listening on port ${port}`);
});

server.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`Port ${port} is already in use. Stop the previous dev server (npm run stop:dev) and try again.`);
  } else {
    console.error(error);
  }
  process.exit(1);
});

function shutdown(signal: string) {
  console.log(`${signal} received, shutting down API...`);
  server.close(() => {
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 5_000).unref();
}

process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));
