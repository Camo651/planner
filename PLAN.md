# PLAN.md — Intelligent Cross-App Task & Calendar Sync Platform

## Executive summary

Build a **containerized, multi-tenant SaaS** that sits between productivity tools as the **single orchestration bottleneck**. Users change tasks in any connected app; the platform ingests events, maintains a **canonical task graph**, asks **Claude** what should propagate where (and when), executes idempotent writes through **pluggable connectors**, and **learns preferences** from outcomes and explicit feedback.

**MVP integrations:** Linear, Microsoft To Do, Google Calendar.  
**Non-goals for v1:** self-hosting, Obsidian/local PKM vaults, arbitrary N-way sync without human-in-the-loop guardrails for destructive actions.

---

## Problem framing

| Challenge | Approach |
|-----------|----------|
| Heterogeneous data models | Canonical domain model + per-connector mappers |
| Duplicate / loop sync | Origin tracking, sync tokens, debounce, circuit breakers |
| Wrong cross-app propagation | LLM policy layer + hard rules + user-learned constraints |
| OAuth token churn | Central credential vault, refresh workers, connector health |
| “Set and forget” UX | Webhooks/polling + background reconciliation + silent defaults |

**Example flow (your scenario):**

```mermaid
sequenceDiagram
  participant Linear
  participant Ingest as IngestAPI
  participant Canon as CanonicalStore
  participant Policy as ClaudePolicy
  participant Exec as SyncExecutor
  participant MSTodo as MicrosoftToDo
  participant GCal as GoogleCalendar

  Linear->>Ingest: issue.assigned webhook
  Ingest->>Canon: upsert WorkItem + provenance
  Canon->>Policy: context bundle (user prefs, calendars, lists)
  Policy-->>Exec: actions: add MSTodo work list, schedule GCal block
  Exec->>MSTodo: create task (idempotent key)
  Exec->>GCal: create event tomorrow PM
  MSTodo->>Ingest: personal task created
  Ingest->>Policy: classify personal vs work
  Policy-->>Exec: GCal evening only, skip Linear
  Exec->>GCal: create personal block
```

---

## High-level architecture

```mermaid
flowchart TB
  subgraph edge [Edge]
    WH[Webhook receivers]
    Poll[Polling schedulers]
  end

  subgraph core [Core services]
    Ingest[Ingestion service]
    Canon[(Postgres canonical store)]
    Queue[(Redis job queue)]
    Policy[Policy service - Claude]
    Exec[Sync executor]
    Learn[Preference learning]
  end

  subgraph connectors [Connector plugins]
    CLinear[linear-connector]
    CMSTodo[mstodo-connector]
    CGCal[gcal-connector]
  end

  WH --> Ingest
  Poll --> Ingest
  Ingest --> Canon
  Ingest --> Queue
  Queue --> Policy
  Policy --> Exec
  Exec --> connectors
  connectors --> Canon
  Learn --> Canon
  Policy --> Learn
```

**Runtime processes (inside containers):**

1. **planner-api** — HTTP: auth, OAuth callbacks, webhooks, health, audit API; enqueues jobs
2. **planner-worker** — BullMQ consumers: ingest → policy (Claude) → execute → reconcile → token refresh

Both services share the same image/build context and root `.env`. Split into two Compose services so API stays responsive while workers scale independently later.

**Infrastructure (Compose):** Postgres, Redis, one-shot `db-migrate`. Optional `planner-ui` in phase 2.

K8s is a later packaging of the same images — not required for MVP.

---

## Monorepo & deployment (Terrazzo-style)

Mirror the patterns from [mosaiq-software/terrazzo](https://github.com/mosaiq-software/terrazzo): **npm workspaces**, **one root `.env`**, **one production `docker-compose.yml`**, lightweight **`docker-compose.dev.yml`** for local infra only, and **Dockerfiles that build from repo root** with `npm ci --include-workspace-root`.

### Terrazzo patterns we adopt

| Terrazzo | Planner equivalent |
|----------|-------------------|
| `terrazzo-common` | `planner-common` — types, zod schemas, config loader, connector-sdk, policy types |
| `terrazzo-db` | `planner-db` — Sequelize/Drizzle schema, migrations, migrate CLI |
| `terrazzo-api` | `planner-api` — Express/Fastify HTTP + webhook ingress |
| `terrazzo-ui` | `planner-ui` (phase 2) — connection setup, audit log |
| Root `package.json` workspaces + scripts | Same |
| `scripts/postinstall.mjs` builds common + db | Same |
| `docker-compose.yml` + `env_file: .env` on every service | Same |
| `db-migrate` one-shot service before `api` starts | Same |
| `docker-compose.dev.yml` — Redis only for bare-metal dev | Postgres + Redis for dev (see below) |
| `VOLUME_PATH` host bind mounts | `VOLUME_PATH` for Postgres data + Redis AOF |

### Repository layout

```
planner/
├── PLAN.md
├── .env.sample                 # single source of truth — copy to .env
├── .env                        # gitignored; used by Compose + local npm scripts
├── package.json                # workspaces + orchestration scripts
├── package-lock.json
├── docker-compose.yml          # full stack: api, worker, db-migrate, postgres, redis
├── docker-compose.dev.yml      # dev infra only (postgres + redis on host ports)
├── prettier.config.mjs
├── scripts/
│   ├── postinstall.mjs         # build planner-common + planner-db after npm i
│   ├── clean.mjs
│   └── before-push.mjs
├── planner-common/             # @planner/common — shared types, connector-sdk, policy schemas
├── planner-db/                 # @planner/db — schema, migrations, models
├── planner-connectors/         # @planner/connectors — linear, mstodo, gcal (workspace pkg)
├── planner-api/                # @planner/api — HTTP server
├── planner-worker/             # @planner/worker — queue consumers (separate package, same env)
└── planner-ui/                 # (phase 2) React admin/onboarding
```

**Why flat `planner-*` packages (not `apps/` + `packages/`):** matches Terrazzo conventions, simpler Docker `COPY` lines, and workspace dependency names like `@planner/common`.

### Root `package.json` scripts (target)

```json
{
  "workspaces": [
    "planner-common",
    "planner-db",
    "planner-connectors",
    "planner-api",
    "planner-worker"
  ],
  "scripts": {
    "start": "concurrently \"npm run build-watch\" \"npm run start:api\" \"npm run start:worker\"",
    "start:api": "cd planner-api && npm run start",
    "start:worker": "cd planner-worker && npm run start",
    "infra:start": "docker compose -f docker-compose.dev.yml up -d",
    "infra:stop": "docker compose -f docker-compose.dev.yml down",
    "build-watch": "concurrently \"npm run build:common\" \"npm run build:db\"",
    "build:common:once": "cd planner-common && npm run build",
    "build:db:once": "cd planner-db && npm run build",
    "migrate:db": "cd planner-db && npm run migrate:up",
    "compose:up": "docker compose up -d",
    "compose:down": "docker compose down",
    "postinstall": "node ./scripts/postinstall.mjs"
  }
}
```

Local dev (Terrazzo-like, 3–4 terminals):

1. `npm i` (postinstall builds shared packages)
2. `npm run infra:start` (Postgres + Redis from `docker-compose.dev.yml`)
3. `cp .env.sample .env` and fill secrets
4. `npm run migrate:db`
5. `npm run build-watch` + `npm run start:api` + `npm run start:worker`

Or `npm run start` to run API + worker + watchers in one terminal (less ergonomic while debugging).

Production / staging: **`docker compose up`** only — no manual migrate; `db-migrate` service runs first.

### Single root `.env`

All packages read configuration via `planner-common` config module that loads **only** `dotenv` from the repo root (same pattern as Terrazzo API loading parent `.env`). Docker services mount the same file:

```yaml
env_file:
  - .env
```

**`.env.sample` categories:**

```bash
# App
PLANNER_ENV=development
API_URL=http://localhost
API_PORT=3001
PUBLIC_WEBHOOK_BASE_URL=https://your-ngrok-or-domain.example  # for OAuth + vendor webhooks

# Persistence
VOLUME_PATH=./volumes
DATABASE_URL=postgresql://planner:planner@postgres:5432/planner
REDIS_URL=redis://redis:6379

# Auth (app users)
AUTH_JWT_SECRET=...
# SESSION_SECRET=...

# Claude
ANTHROPIC_API_KEY=...

# Connectors (MVP)
LINEAR_CLIENT_ID=
LINEAR_CLIENT_SECRET=
LINEAR_WEBHOOK_SECRET=

MICROSOFT_CLIENT_ID=
MICROSOFT_CLIENT_SECRET=
MICROSOFT_TENANT=common

GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=

# Encryption for stored OAuth tokens
TOKEN_ENCRYPTION_KEY=...   # 32-byte base64

# Worker tuning
WORKER_CONCURRENCY=5
POLICY_DEBOUNCE_MS=10000
```

Never commit `.env`. Document every variable in `PLAN.md` and `.env.sample`.

### `docker-compose.yml` (single file — full stack)

```mermaid
flowchart LR
  subgraph compose [docker-compose.yml]
    migrate[db-migrate]
    pg[(postgres)]
    redis[(redis)]
    api[planner-api]
    worker[planner-worker]
  end

  migrate --> pg
  api --> migrate
  worker --> migrate
  api --> pg
  api --> redis
  worker --> pg
  worker --> redis
```

**Services:**

| Service | Role | Depends on |
|---------|------|------------|
| `postgres` | Primary store | — |
| `redis` | BullMQ + rate limits | healthy |
| `db-migrate` | `npm run migrate:up` in planner-db image | postgres healthy |
| `planner-api` | HTTP, webhooks, OAuth | db-migrate success, redis healthy |
| `planner-worker` | Queue processors | db-migrate success, redis healthy |

Example skeleton (aligned with [Terrazzo compose](https://github.com/mosaiq-software/terrazzo/blob/develop/docker-compose.yml)):

```yaml
services:
  postgres:
    image: postgres:16-alpine
    env_file: [.env]
    environment:
      POSTGRES_USER: ${POSTGRES_USER}
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD}
      POSTGRES_DB: ${POSTGRES_DB}
    volumes:
      - ${VOLUME_PATH}/postgres:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U ${POSTGRES_USER}"]
      interval: 10s
      retries: 5

  redis:
    image: redis:7-alpine
    command: redis-server --appendonly yes
    volumes:
      - ${VOLUME_PATH}/redis:/data
    networks: [cache]
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]

  db-migrate:
    build:
      context: .
      dockerfile: ./planner-db/Dockerfile
    restart: "no"
    command: ["npm", "run", "migrate:up"]
    env_file: [.env]
    depends_on:
      postgres: { condition: service_healthy }

  planner-api:
    build:
      context: .
      dockerfile: ./planner-api/Dockerfile
    ports: ["${API_PORT}:${API_PORT}"]
    env_file: [.env]
    depends_on:
      db-migrate: { condition: service_completed_successfully }
      redis: { condition: service_healthy }
    healthcheck:
      test: ["CMD", "curl", "-f", "http://0.0.0.0:${API_PORT}/health"]
    restart: always

  planner-worker:
    build:
      context: .
      dockerfile: ./planner-worker/Dockerfile
    env_file: [.env]
    depends_on:
      db-migrate: { condition: service_completed_successfully }
      redis: { condition: service_healthy }
    restart: always

networks:
  cache:
    internal: true
```

### `docker-compose.dev.yml` (infra only)

Like Terrazzo’s dev compose ([reference](https://github.com/mosaiq-software/terrazzo/blob/develop/docker-compose.dev.yml)): **no app containers** — developers run `planner-api` and `planner-worker` on the host with `tsx watch`, while Postgres and Redis run in Docker with published ports (`5432`, `6379`). `.env` uses `localhost` hosts instead of service names.

### Dockerfiles (repo-root context)

Each Dockerfile follows Terrazzo’s pattern:

```dockerfile
FROM node:22
WORKDIR /workspace
COPY package*.json ./
COPY scripts ./scripts/
COPY planner-common ./planner-common/
COPY planner-db ./planner-db/
COPY planner-connectors ./planner-connectors/
COPY planner-api ./planner-api/   # or planner-worker
RUN npm ci --include-workspace-root
WORKDIR /workspace/planner-api
CMD ["npm", "run", "start:prod"]
```

- **`planner-db/Dockerfile`** — used only by `db-migrate`; copies common + db only (smaller image).
- **`planner-api/Dockerfile`** — copies all packages the API imports.
- **`planner-worker/Dockerfile`** — same dependency set as API (connectors + policy).

`start:prod` runs compiled JS (`node dist/index.js`) or `tsx` in early MVP — prefer `tsc` build in CI.

### Config loading contract (`planner-common`)

```ts
// resolve .env from monorepo root whether cwd is planner-api or planner-worker
import { config } from '@planner/common';
// config.apiPort, config.databaseUrl, config.anthropicApiKey — all from process.env
```

Fail fast at boot if required keys missing (Zod `envSchema` in `planner-common`).

### Package dependency graph

```mermaid
flowchart BT
  common[planner-common]
  db[planner-db]
  conn[planner-connectors]
  api[planner-api]
  worker[planner-worker]

  db --> common
  conn --> common
  api --> common
  api --> db
  api --> conn
  worker --> common
  worker --> db
  worker --> conn
```

Shared connector + policy logic lives in `planner-common` / `planner-connectors`; **no duplicate env parsing** in api vs worker.

**Runtime:** Node 22 LTS, strict TypeScript, `zod` at every boundary (Terrazzo-style type safety).

---

## Canonical domain model

All connectors **read/write through mappers** to these entities. This is the lingua franca the LLM reasons over.

### Core entities

- **User** — tenant identity, timezone (`IANA`), working hours profile
- **Connection** — OAuth tokens + scopes + connector type + health
- **SourceRecord** — immutable-ish snapshot of remote object (`externalId`, `connector`, `etag`, `rawPayload`, `fetchedAt`)
- **WorkItem** — unified task/issue/event abstraction
  - `kind`: `task` | `issue` | `calendar_block` | `note` (notes deferred post-MVP)
  - `title`, `description`, `status`, `priority`, `dueAt`, `scheduledStart/End`
  - `domains`: `work` | `personal` | `unknown` (LLM + rules)
  - `labels[]`, `assignee`, `projectRef`
- **SyncLink** — edges in the propagation graph: `(workItemId, targetConnectionId, targetExternalId, linkType, lastSyncedAt)`
- **SyncJob** — unit of work: `{ origin: SourceRecord, trigger: created|updated|deleted, correlationId }`
- **Action** — executor instruction: `{ type, connectionId, payload, idempotencyKey }`
- **UserPreference** — structured + embedding-friendly text derived from behavior
- **AuditLog** — every inbound event, LLM decision, outbound write (GDPR/export)

### Provenance (anti-loop)

Every `WorkItem` carries:

```ts
provenance: {
  originConnector: string;
  originExternalId: string;
  lastModifiedBy: 'user' | 'system' | connectorId;
  syncGeneration: number; // increment on system writes
}
```

**Rule:** executor writes set `lastModifiedBy: system` and bump `syncGeneration`. Ingest ignores echo events where `syncGeneration` matches expected echo window (debounce 30–120s per link).

### Idempotency

`idempotencyKey = hash(userId, actionType, targetConnectionId, stableFacet)`  
Stable facets: Linear issue id, MSTodo listId+title hash, GCal `iCalUID` or deterministic slot key.

---

## Connector SDK (modularity contract)

[`planner-common/src/connector-sdk`](planner-common/src/connector-sdk) (or `planner-connectors` re-exports) defines the plugin surface every integration implements.

```ts
interface Connector {
  readonly id: string; // "linear" | "microsoft-todo" | "google-calendar"
  readonly capabilities: Capability[]; // read_tasks, write_tasks, read_calendar, write_calendar, webhooks

  // OAuth
  getAuthUrl(state: string): string;
  handleCallback(code: string): Promise<TokenSet>;

  // Inbound
  verifyWebhook(req: Request): boolean;
  parseWebhook(req: Request): NormalizedEvent[];
  poll?(cursor: string): Promise<PollResult>; // fallback

  // Mapping
  toCanonical(record: RemoteRecord): WorkItem;
  fromCanonical(item: WorkItem, action: ActionType): RemoteWrite;

  // Outbound
  execute(action: Action): Promise<ExecuteResult>;
}
```

**Registry:** `connectors.register(new LinearConnector())` at boot; config drives which are enabled per environment.

**Capability matrix (MVP):**

| Connector | Read tasks | Write tasks | Read cal | Write cal | Webhooks |
|-----------|------------|-------------|----------|-----------|----------|
| Linear | issues | comments/status (limited) | — | — | yes |
| MS To Do | lists/tasks | create/update/complete | — | — | polling (Graph delta) |
| Google Calendar | events | create/update/delete | events | events | push notifications |

Design connectors as **thin API clients + mappers**; no business logic beyond vendor quirks.

---

## Ingestion pipeline

### Triggers

1. **Webhooks** (Linear, Google Calendar push channels)
2. **Microsoft Graph delta queries** on interval (To Do lacks reliable universal webhooks for all tenants)
3. **Reconciler** nightly: compare `SourceRecord.etag` / `updatedAt` vs remote

### Normalized event shape

```ts
type NormalizedEvent = {
  connectionId: string;
  connector: string;
  externalId: string;
  eventType: 'created' | 'updated' | 'deleted';
  occurredAt: Date;
  payload: unknown;
};
```

### Processing steps

1. Verify signature / token
2. Load `Connection`, reject if `paused` or `unhealthy`
3. Map → `WorkItem` upsert in transaction
4. Detect if **user-originated** vs **system echo** → skip if echo
5. Enqueue `SyncJob` with `correlationId`
6. Write `AuditLog` row `ingest.received`

**Debouncing:** coalesce multiple updates to same `externalId` within 10s into one job.

---

## Policy layer (Claude)

The LLM is **not** a free-form agent with tool access in v1. It is a **structured decision function**: input context → validated JSON plan.

### Why structured output

- Predictable executor behavior
- Testability (golden fixtures)
- Safety rails (deny lists, max actions per job)
- Cost control (single call per debounced job)

### Context bundle (built in code, not by the model)

```ts
type PolicyContext = {
  user: { timezone, workingHours, role? };
  trigger: { connector, eventType, workItem snapshot };
  linkedItems: SyncLink[]; // what already exists elsewhere
  preferences: UserPreference[]; // top-K relevant
  calendarSummary: { busyBlocks next 7d }; // redacted titles ok
  listMapping: { workListId, personalListId }; // MSTodo
  hardRules: string[]; // e.g. "never create Linear from personal"
};
```

### Claude call pattern

- **Model:** Claude (Sonnet for routine, Opus optional for complex weekly replan)
- **API:** Messages API with **tool use disabled**; require `response_format` / JSON schema
- **Output schema (`PolicyDecision`):**

```ts
{
  classification: { domain: 'work'|'personal', confidence: number };
  rationale: string; // stored for audit + learning
  actions: Array<{
    connector: 'microsoft-todo' | 'google-calendar' | 'linear';
    type: 'create' | 'update' | 'delete' | 'noop';
    params: Record<string, unknown>; // connector-specific, validated per action
  }>;
  schedule?: { start: ISO8601; end: ISO8601; reason: string };
  suppress?: { connector: string; reason: string }[];
}
```

### Hard rules (always enforced in code after LLM)

Examples aligned with your scenarios:

- **Personal → never Linear** unless user explicitly tagged `force_work`
- **Linear assignment → MSTodo work list** if `domain=work` and list mapping exists
- **Calendar writes** respect working hours unless `priority=critical` or user override
- **Max 5 actions per job**; destructive deletes require `confidence > 0.9` or human queue (phase 2)

### Prompt versioning

Store `promptVersion` on each decision; A/B in shadow mode before promoting.

### Failure modes

- Invalid JSON → retry once with repair prompt → else `noop` + alert
- Claude timeout → queue retry with exponential backoff
- Low confidence (`< 0.6`) → apply only **safe** actions (e.g. MSTodo create) skip calendar moves

---

## Sync executor

1. Load `PolicyDecision` + validate each `action` with zod per connector
2. Sort actions: **creates before links**, calendar after task identity exists
3. For each action:
   - Resolve `idempotencyKey`
   - Call `connector.execute`
   - Upsert `SyncLink` on success
   - Update `SourceRecord` for target side
4. On partial failure: mark job `partial`, schedule compensating retry (no automatic delete elsewhere)

### Mapping examples (MVP)

| Source | Condition | Target | Action |
|--------|-----------|--------|--------|
| Linear issue assigned to user | work | MS To Do | create in `@work` list, link |
| Linear issue | — | GCal | optional focus block (policy decides time) |
| MS To Do personal list | personal | GCal | evening block, no Linear |
| MS To Do work list complete | work | Linear | comment or state transition if link exists |
| GCal event moved | linked task | MS To Do / Linear | update `dueAt` / notify only (v1 conservative) |

Start **conservative** on bidirectional calendar ↔ task edits to avoid fight conditions.

---

## Learning & personalization

“Learn behavior over time” = **explicit structured preferences** + **implicit signal aggregation**, not fine-tuning Claude.

### Signals captured

- User edits after system action (title/time/list changed within 24h)
- User deletes system-created items
- User manual reclassification (future UI: “always personal”)
- Accepted schedule slots (calendar block not moved)
- Working hours inferred from calendar density

### `UserPreference` store

```ts
{
  key: 'schedule.work.deep_work' | 'routing.personal.skip_linear' | ...;
  value: JSON;
  weight: number; // reinforcement
  source: 'implicit' | 'explicit';
  updatedAt: Date;
}
```

### Retrieval at policy time

- Top-K preferences by embedding similarity to current `WorkItem` (pgvector) **or** simple keyword tags in v1
- Inject into `PolicyContext.preferences`

### Weekly optimizer (phase 2)

Batch job: Claude reviews last 7d audit + preferences → proposes updated `workingHours` and list mappings → user email digest (optional approve).

---

## Auth & connections

### User auth

- **Clerk / Auth0 / Supabase Auth** for app login (email + OAuth)
- JWT for API; internal service mesh mTLS later

### Connector OAuth (per user)

| Connector | OAuth flow | Scopes (indicative) |
|-----------|------------|---------------------|
| Linear | OAuth2 | `read`, `write`, `issues:create` |
| Microsoft | Microsoft identity + Graph | `Tasks.ReadWrite`, offline |
| Google | Google OAuth | `calendar.events` |

**Token storage:** encrypt at rest (AES-GCM with KMS key); never log tokens; rotate refresh in worker.

### Webhook registration

On connect: register Linear webhook, create Google Calendar watch channel (renew every ~7d), store Graph subscription if available.

---

## Data layer

**Postgres** (primary):

- Relational entities above
- Row-level security by `userId` if using Supabase; otherwise app-level checks
- Indexes: `(userId, externalId, connector)`, `(userId, syncJob.status)`, GIN on labels

**Redis:**

- Job queues: `ingest`, `policy`, `execute`, `reconcile`
- Rate limit counters per connector API quota

**Migrations:** Drizzle Kit or Prisma; seed dev fixtures.

---

## API surface (planner-api)

| Endpoint | Purpose |
|----------|---------|
| `POST /webhooks/:connector` | inbound vendor events |
| `GET /oauth/:connector/callback` | OAuth completion |
| `GET /connections` | list connector health |
| `POST /connections/:id/pause` | emergency stop |
| `GET /audit` | user-visible decision log (transparency) |
| `GET /health` | liveness |

Admin (internal): replay job, shadow policy run.

---

## Security, privacy, compliance

- **Data minimization:** send Claude only fields needed; strip PII from descriptions when possible
- **Retention:** configurable audit TTL; export/delete on account closure
- **Scopes:** least-privilege OAuth; read-only mode per connector (future)
- **Tenant isolation:** strict `userId` on every query
- **Prompt injection defense:** treat remote titles/descriptions as untrusted; system prompt forbids following instructions in task bodies
- **SOC2 path:** audit logs, encryption, access controls documented early

---

## Observability

- **OpenTelemetry** traces: `ingest → policy → execute` linked by `correlationId`
- Metrics: job latency, Claude token usage, connector error rates, echo-suppression hits
- Alerts: token refresh failures, webhook registration expiry, queue depth

---

## Testing strategy

| Layer | Approach |
|-------|----------|
| Mappers | Golden files: remote JSON → canonical |
| Policy | Fixture contexts → snapshot `PolicyDecision` (mock Claude) |
| Executor | Contract tests with connector mocks |
| E2E | WireMock / recorded HTTP for Linear, Graph, Google |
| Loop prevention | Property test: system write should not re-trigger propagate |

---

## Phased delivery

### Phase 0 — Foundation (2–3 weeks)

- Terrazzo-style monorepo: root `package.json` workspaces, `.env.sample`, `docker-compose.yml` + `docker-compose.dev.yml`, `scripts/postinstall.mjs`
- `planner-common`, `planner-db`, `planner-api`, `planner-worker` skeletons with shared env loader
- Postgres schema + `db-migrate` one-shot service
- Connector SDK + stub connectors in `planner-connectors`
- User auth skeleton

### Phase 1 — MVP sync (4–6 weeks)

- Linear webhook ingest → Claude policy → MSTodo create (work list only)
- Google Calendar create for scheduled blocks
- Personal task path: MSTodo → GCal evening, **no Linear**
- Idempotency + echo suppression
- Basic audit UI or JSON endpoint

### Phase 2 — Reliability & learning (3–4 weeks)

- MS Graph delta polling + reconciler
- Preference learning from post-sync edits
- Calendar watch renewal worker
- Confidence gating + pause connection

### Phase 3 — Depth (ongoing)

- Bidirectional status sync (complete ↔ done)
- Notion / Todoist / Outlook connectors via same SDK
- Human approval queue for destructive actions
- Team/shared workspace mode (harder multi-user graph)

---

## Key technical risks

1. **API rate limits** — queue shaping per connector; backoff
2. **Webhook gaps** — reconciler mandatory, not optional
3. **Calendar/task conflicts** — conservative v1: system creates blocks, user moves freely, learning adapts
4. **LLM cost** — debounce, cache policy for identical fingerprints, classify cheap heuristics first (regex list names) before Claude
5. **Microsoft tenant variance** — feature-detect Graph capabilities

---

## Cost model (rough)

- Claude: ~1 call per debounced user edit; Sonnet ≈ few cents per thousand jobs at typical context sizes
- Infra: single `docker-compose.yml` per environment; scale worker replicas in Compose/K8s later
- OAuth apps: Google Cloud + Azure app registration + Linear OAuth app

---

## Immediate next steps after plan approval

1. Scaffold Terrazzo-style monorepo: root `package.json`, `.env.sample`, `docker-compose.yml`, `docker-compose.dev.yml`, `scripts/postinstall.mjs`, write [`PLAN.md`](PLAN.md) at repo root.
2. Implement `planner-common` (canonical types, env schema, connector-sdk) + `planner-db` (migrations).
3. Add `planner-api` + `planner-worker` Dockerfiles; verify `docker compose up` runs migrate → api + worker with only root `.env`.
4. Build Linear connector in `planner-connectors`: OAuth + webhook + `toCanonical`.
5. Build Microsoft To Do connector: OAuth + Graph delta + work/personal list mapping.
6. Build Google Calendar connector: OAuth + event create + free/busy for policy context.
7. Wire worker policy queue with Claude structured output + golden tests.
8. Local webhook testing: set `PUBLIC_WEBHOOK_BASE_URL` (ngrok) in root `.env`.

---

## Reference links (implementation)

- [Linear Webhooks](https://developers.linear.app/docs/graphql/webhooks)
- [Microsoft Graph To Do API](https://learn.microsoft.com/en-us/graph/api/resources/todo-overview)
- [Google Calendar API](https://developers.google.com/calendar/api/guides/overview)
- [Anthropic Messages API](https://docs.anthropic.com/en/api/messages)
