CREATE TYPE "connection_status" AS ENUM('active', 'paused', 'unhealthy', 'disconnected');
CREATE TYPE "connector_type" AS ENUM('linear', 'microsoft-todo', 'google-calendar');
CREATE TYPE "sync_job_status" AS ENUM('pending', 'processing', 'completed', 'failed', 'partial');
CREATE TYPE "work_item_domain" AS ENUM('work', 'personal', 'unknown');
CREATE TYPE "work_item_kind" AS ENUM('task', 'issue', 'calendar_block', 'note');
CREATE TYPE "work_item_status" AS ENUM('open', 'in_progress', 'done', 'cancelled', 'unknown');

CREATE TABLE IF NOT EXISTS "users" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "email" text NOT NULL UNIQUE,
  "timezone" text DEFAULT 'UTC' NOT NULL,
  "working_hours" jsonb,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "connections" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "connector" "connector_type" NOT NULL,
  "status" "connection_status" DEFAULT 'active' NOT NULL,
  "encrypted_tokens" text,
  "metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "connections_user_idx" ON "connections" ("user_id");

CREATE TABLE IF NOT EXISTS "work_items" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "kind" "work_item_kind" NOT NULL,
  "title" text NOT NULL,
  "description" text,
  "status" "work_item_status" DEFAULT 'open' NOT NULL,
  "priority" text DEFAULT 'none' NOT NULL,
  "due_at" timestamptz,
  "scheduled_start" timestamptz,
  "scheduled_end" timestamptz,
  "domain" "work_item_domain" DEFAULT 'unknown' NOT NULL,
  "labels" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "assignee" text,
  "project_ref" text,
  "provenance" jsonb NOT NULL,
  "metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "work_items_user_idx" ON "work_items" ("user_id");

CREATE TABLE IF NOT EXISTS "source_records" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "connection_id" uuid NOT NULL REFERENCES "connections"("id") ON DELETE cascade,
  "connector" text NOT NULL,
  "external_id" text NOT NULL,
  "work_item_id" uuid REFERENCES "work_items"("id") ON DELETE set null,
  "etag" text,
  "raw_payload" jsonb NOT NULL,
  "fetched_at" timestamptz DEFAULT now() NOT NULL,
  UNIQUE ("connection_id", "external_id")
);
CREATE INDEX IF NOT EXISTS "source_records_lookup_idx" ON "source_records" ("user_id", "connector", "external_id");

CREATE TABLE IF NOT EXISTS "sync_links" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "work_item_id" uuid NOT NULL REFERENCES "work_items"("id") ON DELETE cascade,
  "source_connection_id" uuid NOT NULL REFERENCES "connections"("id") ON DELETE cascade,
  "target_connection_id" uuid NOT NULL REFERENCES "connections"("id") ON DELETE cascade,
  "target_external_id" text NOT NULL,
  "link_type" text NOT NULL,
  "last_synced_at" timestamptz DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "sync_links_work_item_idx" ON "sync_links" ("work_item_id");

CREATE TABLE IF NOT EXISTS "sync_jobs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "connection_id" uuid NOT NULL REFERENCES "connections"("id") ON DELETE cascade,
  "work_item_id" uuid REFERENCES "work_items"("id") ON DELETE set null,
  "external_id" text NOT NULL,
  "connector" text NOT NULL,
  "trigger" text NOT NULL,
  "correlation_id" uuid NOT NULL,
  "status" "sync_job_status" DEFAULT 'pending' NOT NULL,
  "payload" jsonb,
  "policy_decision" jsonb,
  "error" text,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "sync_jobs_user_status_idx" ON "sync_jobs" ("user_id", "status");
CREATE INDEX IF NOT EXISTS "sync_jobs_correlation_idx" ON "sync_jobs" ("correlation_id");

CREATE TABLE IF NOT EXISTS "user_preferences" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "key" text NOT NULL,
  "value" jsonb NOT NULL,
  "weight" real DEFAULT 1 NOT NULL,
  "source" text NOT NULL,
  "tags" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "user_preferences_user_key_idx" ON "user_preferences" ("user_id", "key");

CREATE TABLE IF NOT EXISTS "audit_logs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "correlation_id" uuid,
  "event_type" text NOT NULL,
  "payload" jsonb NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "audit_logs_user_idx" ON "audit_logs" ("user_id");
CREATE INDEX IF NOT EXISTS "audit_logs_correlation_idx" ON "audit_logs" ("correlation_id");

CREATE TABLE IF NOT EXISTS "executed_actions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "sync_job_id" uuid NOT NULL REFERENCES "sync_jobs"("id") ON DELETE cascade,
  "idempotency_key" text NOT NULL UNIQUE,
  "connector" text NOT NULL,
  "action_type" text NOT NULL,
  "target_external_id" text,
  "payload" jsonb NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "echo_suppressions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "connection_id" uuid NOT NULL REFERENCES "connections"("id") ON DELETE cascade,
  "external_id" text NOT NULL,
  "sync_generation" integer NOT NULL,
  "expires_at" timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS "echo_suppression_lookup_idx" ON "echo_suppressions" ("connection_id", "external_id");
