import {
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uuid,
  real,
  unique,
} from 'drizzle-orm/pg-core';

export const connectionStatusEnum = pgEnum('connection_status', [
  'active',
  'paused',
  'unhealthy',
  'disconnected',
]);

export const connectorEnum = pgEnum('connector_type', [
  'linear',
  'microsoft-todo',
  'google-calendar',
]);

export const syncJobStatusEnum = pgEnum('sync_job_status', [
  'pending',
  'processing',
  'completed',
  'failed',
  'partial',
]);

export const workItemDomainEnum = pgEnum('work_item_domain', ['work', 'personal', 'unknown']);
export const workItemKindEnum = pgEnum('work_item_kind', ['task', 'issue', 'calendar_block', 'note']);
export const workItemStatusEnum = pgEnum('work_item_status', [
  'open',
  'in_progress',
  'done',
  'cancelled',
  'unknown',
]);

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull().unique(),
  googleId: text('google_id').unique(),
  timezone: text('timezone').notNull().default('UTC'),
  workingHours: jsonb('working_hours'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const connections = pgTable(
  'connections',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    connector: connectorEnum('connector').notNull(),
    status: connectionStatusEnum('status').notNull().default('active'),
    encryptedTokens: text('encrypted_tokens'),
    metadata: jsonb('metadata').notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('connections_user_idx').on(table.userId)],
);

export const sourceRecords = pgTable(
  'source_records',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    connectionId: uuid('connection_id')
      .notNull()
      .references(() => connections.id, { onDelete: 'cascade' }),
    connector: text('connector').notNull(),
    externalId: text('external_id').notNull(),
    workItemId: uuid('work_item_id').references(() => workItems.id, { onDelete: 'set null' }),
    etag: text('etag'),
    rawPayload: jsonb('raw_payload').notNull(),
    fetchedAt: timestamp('fetched_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('source_records_lookup_idx').on(table.userId, table.connector, table.externalId),
    unique('source_records_connection_external_unique').on(table.connectionId, table.externalId),
  ],
);

export const workItems = pgTable(
  'work_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: workItemKindEnum('kind').notNull(),
    title: text('title').notNull(),
    description: text('description'),
    status: workItemStatusEnum('status').notNull().default('open'),
    priority: text('priority').notNull().default('none'),
    dueAt: timestamp('due_at', { withTimezone: true }),
    scheduledStart: timestamp('scheduled_start', { withTimezone: true }),
    scheduledEnd: timestamp('scheduled_end', { withTimezone: true }),
    domain: workItemDomainEnum('domain').notNull().default('unknown'),
    labels: jsonb('labels').notNull().default([]),
    assignee: text('assignee'),
    projectRef: text('project_ref'),
    provenance: jsonb('provenance').notNull(),
    metadata: jsonb('metadata').notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('work_items_user_idx').on(table.userId)],
);

export const syncLinks = pgTable(
  'sync_links',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workItemId: uuid('work_item_id')
      .notNull()
      .references(() => workItems.id, { onDelete: 'cascade' }),
    sourceConnectionId: uuid('source_connection_id')
      .notNull()
      .references(() => connections.id, { onDelete: 'cascade' }),
    targetConnectionId: uuid('target_connection_id')
      .notNull()
      .references(() => connections.id, { onDelete: 'cascade' }),
    targetExternalId: text('target_external_id').notNull(),
    linkType: text('link_type').notNull(),
    lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('sync_links_work_item_idx').on(table.workItemId)],
);

export const syncJobs = pgTable(
  'sync_jobs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    connectionId: uuid('connection_id')
      .notNull()
      .references(() => connections.id, { onDelete: 'cascade' }),
    workItemId: uuid('work_item_id').references(() => workItems.id, { onDelete: 'set null' }),
    externalId: text('external_id').notNull(),
    connector: text('connector').notNull(),
    trigger: text('trigger').notNull(),
    correlationId: uuid('correlation_id').notNull(),
    status: syncJobStatusEnum('status').notNull().default('pending'),
    payload: jsonb('payload'),
    policyDecision: jsonb('policy_decision'),
    error: text('error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('sync_jobs_user_status_idx').on(table.userId, table.status),
    index('sync_jobs_correlation_idx').on(table.correlationId),
  ],
);

export const userPreferences = pgTable(
  'user_preferences',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    value: jsonb('value').notNull(),
    weight: real('weight').notNull().default(1),
    source: text('source').notNull(),
    tags: jsonb('tags').notNull().default([]),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('user_preferences_user_key_idx').on(table.userId, table.key)],
);

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    correlationId: uuid('correlation_id'),
    eventType: text('event_type').notNull(),
    payload: jsonb('payload').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('audit_logs_user_idx').on(table.userId),
    index('audit_logs_correlation_idx').on(table.correlationId),
  ],
);

export const executedActions = pgTable(
  'executed_actions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    syncJobId: uuid('sync_job_id')
      .notNull()
      .references(() => syncJobs.id, { onDelete: 'cascade' }),
    idempotencyKey: text('idempotency_key').notNull().unique(),
    connector: text('connector').notNull(),
    actionType: text('action_type').notNull(),
    targetExternalId: text('target_external_id'),
    payload: jsonb('payload').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
);

export const echoSuppressions = pgTable(
  'echo_suppressions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    connectionId: uuid('connection_id')
      .notNull()
      .references(() => connections.id, { onDelete: 'cascade' }),
    externalId: text('external_id').notNull(),
    syncGeneration: integer('sync_generation').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (table) => [index('echo_suppression_lookup_idx').on(table.connectionId, table.externalId)],
);
