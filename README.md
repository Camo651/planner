# Planner

Intelligent cross-app task and calendar sync platform.

## Quick start

```bash
cp .env.sample .env
npm i
npm run infra:start
npm run migrate:db
npm run start
```

Browse the database with Drizzle Studio (requires Postgres running via `infra:start`):

```bash
npm run db:studio
```

Opens https://local.drizzle.studio (local proxy on port 4983).

Open http://localhost:8080 — sign in with Google, then connect Linear / Microsoft To Do / Google Calendar.

Register these Google OAuth redirect URIs:
- `http://localhost:3001/api/auth/google/callback` (sign-in)
- `http://localhost:3001/oauth/google-calendar/callback` (Calendar connector)

## Architecture

| Package | Purpose |
|---------|---------|
| `planner-common` | Types, JWT auth, config, connector SDK, policy, queues |
| `planner-db` | Postgres schema, migrations, repositories |
| `planner-connectors` | Linear, Microsoft To Do, Google Calendar |
| `planner-api` | REST API + OAuth callbacks + webhooks |
| `planner-worker` | Ingest → policy → execute pipeline |
| `planner-ui` | React onboarding and connection management |

## Environment

Copy `.env.sample` to `.env`. For local dev use `localhost` hosts. For `docker compose up`, service hostnames are overridden in `docker-compose.yml`.

Required to sign in and sync:
- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` (Google sign-in + Calendar)
- `ANTHROPIC_API_KEY`
- `LINEAR_CLIENT_ID`, `LINEAR_CLIENT_SECRET`, `LINEAR_WEBHOOK_SECRET`
- `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET`
- `PUBLIC_WEBHOOK_BASE_URL` (public URL for OAuth callbacks and webhooks, e.g. ngrok)
- `TOKEN_ENCRYPTION_KEY` (32+ char secret)

## Production

```bash
npm run build:all
docker compose up -d --build
```

API serves the built UI and exposes `/api/*` routes. Webhooks: `POST /webhooks/:connector?connectionId=&userId=`.

See [PLAN.md](./PLAN.md) for full architecture.
# planner
