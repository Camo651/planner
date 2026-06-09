import { z } from 'zod';

export const workItemKindSchema = z.enum(['task', 'issue', 'calendar_block', 'note']);
export const workItemDomainSchema = z.enum(['work', 'personal', 'unknown']);
export const workItemStatusSchema = z.enum([
  'open',
  'in_progress',
  'done',
  'cancelled',
  'unknown',
]);
export const workItemPrioritySchema = z.enum(['none', 'low', 'medium', 'high', 'urgent']);

export const provenanceSchema = z.object({
  originConnector: z.string(),
  originExternalId: z.string(),
  lastModifiedBy: z.union([z.literal('user'), z.literal('system'), z.string()]),
  syncGeneration: z.number().int().nonnegative(),
});

export const workItemSchema = z.object({
  id: z.string().uuid().optional(),
  userId: z.string().uuid(),
  kind: workItemKindSchema,
  title: z.string(),
  description: z.string().nullable().optional(),
  status: workItemStatusSchema,
  priority: workItemPrioritySchema,
  dueAt: z.string().datetime().nullable().optional(),
  scheduledStart: z.string().datetime().nullable().optional(),
  scheduledEnd: z.string().datetime().nullable().optional(),
  domain: workItemDomainSchema,
  labels: z.array(z.string()).default([]),
  assignee: z.string().nullable().optional(),
  projectRef: z.string().nullable().optional(),
  provenance: provenanceSchema,
  metadata: z.record(z.unknown()).default({}),
});

export type WorkItem = z.infer<typeof workItemSchema>;
export type WorkItemKind = z.infer<typeof workItemKindSchema>;
export type WorkItemDomain = z.infer<typeof workItemDomainSchema>;
export type Provenance = z.infer<typeof provenanceSchema>;

export const normalizedEventSchema = z.object({
  connectionId: z.string().uuid(),
  connector: z.string(),
  externalId: z.string(),
  eventType: z.enum(['created', 'updated', 'deleted']),
  occurredAt: z.coerce.date(),
  payload: z.unknown(),
  userId: z.string().uuid(),
});

export type NormalizedEvent = z.infer<typeof normalizedEventSchema>;

export const syncJobTriggerSchema = z.enum(['created', 'updated', 'deleted']);

export const syncJobSchema = z.object({
  id: z.string().uuid().optional(),
  userId: z.string().uuid(),
  connectionId: z.string().uuid(),
  workItemId: z.string().uuid().nullable().optional(),
  externalId: z.string(),
  connector: z.string(),
  trigger: syncJobTriggerSchema,
  correlationId: z.string().uuid(),
  status: z.enum(['pending', 'processing', 'completed', 'failed', 'partial']).default('pending'),
  payload: z.unknown().optional(),
});

export type SyncJob = z.infer<typeof syncJobSchema>;

export const syncLinkSchema = z.object({
  id: z.string().uuid().optional(),
  workItemId: z.string().uuid(),
  sourceConnectionId: z.string().uuid(),
  targetConnectionId: z.string().uuid(),
  targetExternalId: z.string(),
  linkType: z.enum(['task', 'calendar_block', 'comment']),
  lastSyncedAt: z.coerce.date(),
});

export type SyncLink = z.infer<typeof syncLinkSchema>;

export const actionSchema = z.object({
  connector: z.enum(['linear', 'microsoft-todo', 'google-calendar']),
  type: z.enum(['create', 'update', 'delete', 'noop']),
  connectionId: z.string().uuid(),
  params: z.record(z.unknown()).default({}),
  idempotencyKey: z.string(),
});

export type Action = z.infer<typeof actionSchema>;

export const userPreferenceSchema = z.object({
  id: z.string().uuid().optional(),
  userId: z.string().uuid(),
  key: z.string(),
  value: z.unknown(),
  weight: z.number().default(1),
  source: z.enum(['implicit', 'explicit']),
  tags: z.array(z.string()).default([]),
  updatedAt: z.coerce.date().optional(),
});

export type UserPreference = z.infer<typeof userPreferenceSchema>;

export const auditLogSchema = z.object({
  id: z.string().uuid().optional(),
  userId: z.string().uuid(),
  correlationId: z.string().uuid().optional(),
  eventType: z.string(),
  payload: z.unknown(),
  createdAt: z.coerce.date().optional(),
});

export type AuditLog = z.infer<typeof auditLogSchema>;

export const connectionSchema = z.object({
  id: z.string().uuid(),
  userId: z.string().uuid(),
  connector: z.enum(['linear', 'microsoft-todo', 'google-calendar']),
  status: z.enum(['active', 'paused', 'unhealthy', 'disconnected']),
  encryptedTokens: z.string().nullable().optional(),
  metadata: z.record(z.unknown()).default({}),
  createdAt: z.coerce.date().optional(),
  updatedAt: z.coerce.date().optional(),
});

export type Connection = z.infer<typeof connectionSchema>;

export const userSchema = z.object({
  id: z.string().uuid(),
  email: z.string().email(),
  timezone: z.string().default('UTC'),
  workingHours: z
    .object({
      start: z.string(),
      end: z.string(),
      days: z.array(z.number().int().min(0).max(6)),
    })
    .optional(),
});

export type User = z.infer<typeof userSchema>;

export const sourceRecordSchema = z.object({
  id: z.string().uuid().optional(),
  userId: z.string().uuid(),
  connectionId: z.string().uuid(),
  connector: z.string(),
  externalId: z.string(),
  etag: z.string().nullable().optional(),
  rawPayload: z.unknown(),
  fetchedAt: z.coerce.date(),
});

export type SourceRecord = z.infer<typeof sourceRecordSchema>;

export function buildIdempotencyKey(
  userId: string,
  actionType: string,
  connectionId: string,
  stableFacet: string,
): string {
  const input = `${userId}:${actionType}:${connectionId}:${stableFacet}`;
  let hash = 0;
  for (let i = 0; i < input.length; i++) {
    hash = (hash << 5) - hash + input.charCodeAt(i);
    hash |= 0;
  }
  return `idem_${Math.abs(hash).toString(36)}_${stableFacet.slice(0, 32)}`;
}

export function isSystemEcho(
  provenance: Provenance,
  expectedGeneration: number,
  withinMs = 120_000,
): boolean {
  if (provenance.lastModifiedBy !== 'system') {
    return false;
  }
  return provenance.syncGeneration >= expectedGeneration;
}
