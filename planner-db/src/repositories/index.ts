import { and, desc, eq, gt } from 'drizzle-orm';
import type { NormalizedEvent, PolicyDecision, Provenance, WorkItem } from '@planner/common';
import { getDb, schema } from '../client.js';

export class WorkItemRepository {
  async upsertFromEvent(
    event: NormalizedEvent,
    workItem: WorkItem,
  ): Promise<{ workItemId: string; isEcho: boolean }> {
    const db = getDb();
    const provenance = workItem.provenance as Provenance;

    const echo = await db.query.echoSuppressions.findFirst({
      where: and(
        eq(schema.echoSuppressions.connectionId, event.connectionId),
        eq(schema.echoSuppressions.externalId, event.externalId),
        gt(schema.echoSuppressions.expiresAt, new Date()),
      ),
    });

    if (echo && provenance.lastModifiedBy === 'system') {
      const existing = await db.query.sourceRecords.findFirst({
        where: and(
          eq(schema.sourceRecords.connectionId, event.connectionId),
          eq(schema.sourceRecords.externalId, event.externalId),
        ),
      });
      return { workItemId: existing?.workItemId ?? '', isEcho: true };
    }

    const existingSource = await db.query.sourceRecords.findFirst({
      where: and(
        eq(schema.sourceRecords.connectionId, event.connectionId),
        eq(schema.sourceRecords.externalId, event.externalId),
      ),
    });

    let workItemId = existingSource?.workItemId ?? workItem.id;

    if (workItemId) {
      const previous = await db.query.workItems.findFirst({
        where: eq(schema.workItems.id, workItemId),
      });

      if (previous) {
        const previousProvenance = previous.provenance as Provenance;
        if (
          provenance.lastModifiedBy === 'user' &&
          previousProvenance.lastModifiedBy === 'system' &&
          previous.updatedAt &&
          Date.now() - previous.updatedAt.getTime() < 86_400_000
        ) {
          const learning = new LearningRepository();
          if (previous.title !== workItem.title) {
            await learning.capturePostSyncEdit({
              userId: event.userId,
              workItemId,
              field: 'title',
              previousValue: previous.title,
              newValue: workItem.title,
              source: 'implicit',
            });
          }
          if (previous.domain !== workItem.domain) {
            await learning.capturePostSyncEdit({
              userId: event.userId,
              workItemId,
              field: 'domain',
              previousValue: previous.domain,
              newValue: workItem.domain,
              source: 'implicit',
            });
          }
        }
      }

      await db
        .update(schema.workItems)
        .set({
          title: workItem.title,
          description: workItem.description ?? null,
          status: workItem.status,
          priority: workItem.priority,
          dueAt: workItem.dueAt ? new Date(workItem.dueAt) : null,
          scheduledStart: workItem.scheduledStart ? new Date(workItem.scheduledStart) : null,
          scheduledEnd: workItem.scheduledEnd ? new Date(workItem.scheduledEnd) : null,
          domain: workItem.domain,
          labels: workItem.labels,
          assignee: workItem.assignee ?? null,
          projectRef: workItem.projectRef ?? null,
          provenance: workItem.provenance,
          metadata: workItem.metadata,
          updatedAt: new Date(),
        })
        .where(eq(schema.workItems.id, workItemId));
    } else {
      const [inserted] = await db
        .insert(schema.workItems)
        .values({
          userId: event.userId,
          kind: workItem.kind,
          title: workItem.title,
          description: workItem.description ?? null,
          status: workItem.status,
          priority: workItem.priority,
          dueAt: workItem.dueAt ? new Date(workItem.dueAt) : null,
          scheduledStart: workItem.scheduledStart ? new Date(workItem.scheduledStart) : null,
          scheduledEnd: workItem.scheduledEnd ? new Date(workItem.scheduledEnd) : null,
          domain: workItem.domain,
          labels: workItem.labels,
          assignee: workItem.assignee ?? null,
          projectRef: workItem.projectRef ?? null,
          provenance: workItem.provenance,
          metadata: workItem.metadata,
        })
        .returning({ id: schema.workItems.id });
      workItemId = inserted.id;
    }

    if (existingSource) {
      await db
        .update(schema.sourceRecords)
        .set({
          rawPayload: event.payload,
          fetchedAt: event.occurredAt,
          workItemId,
        })
        .where(eq(schema.sourceRecords.id, existingSource.id));
    } else {
      await db.insert(schema.sourceRecords).values({
        userId: event.userId,
        connectionId: event.connectionId,
        connector: event.connector,
        externalId: event.externalId,
        workItemId,
        rawPayload: event.payload,
        fetchedAt: event.occurredAt,
      });
    }

    return { workItemId, isEcho: false };
  }

  async findById(id: string) {
    return getDb().query.workItems.findFirst({ where: eq(schema.workItems.id, id) });
  }

  async updateProvenance(id: string, provenance: unknown) {
    await getDb()
      .update(schema.workItems)
      .set({ provenance, updatedAt: new Date() })
      .where(eq(schema.workItems.id, id));
  }
}

export class SyncJobRepository {
  async create(job: {
    userId: string;
    connectionId: string;
    workItemId?: string;
    externalId: string;
    connector: string;
    trigger: string;
    correlationId: string;
    payload?: unknown;
  }) {
    const [row] = await getDb()
      .insert(schema.syncJobs)
      .values(job)
      .returning();
    return row;
  }

  async updateStatus(
    id: string,
    status: 'pending' | 'processing' | 'completed' | 'failed' | 'partial',
    extras?: { policyDecision?: PolicyDecision; error?: string },
  ) {
    await getDb()
      .update(schema.syncJobs)
      .set({
        status,
        policyDecision: extras?.policyDecision,
        error: extras?.error,
        updatedAt: new Date(),
      })
      .where(eq(schema.syncJobs.id, id));
  }

  async findById(id: string) {
    return getDb().query.syncJobs.findFirst({ where: eq(schema.syncJobs.id, id) });
  }
}

export class ConnectionRepository {
  async findById(id: string) {
    return getDb().query.connections.findFirst({ where: eq(schema.connections.id, id) });
  }

  async findByUser(userId: string) {
    return getDb().query.connections.findMany({ where: eq(schema.connections.userId, userId) });
  }

  async findActiveByConnector(userId: string, connector: string) {
    return getDb().query.connections.findFirst({
      where: and(
        eq(schema.connections.userId, userId),
        eq(schema.connections.connector, connector as 'linear' | 'microsoft-todo' | 'google-calendar'),
        eq(schema.connections.status, 'active'),
      ),
    });
  }

  async updateStatus(id: string, status: 'active' | 'paused' | 'unhealthy' | 'disconnected') {
    await getDb()
      .update(schema.connections)
      .set({ status, updatedAt: new Date() })
      .where(eq(schema.connections.id, id));
  }

  async upsertTokens(id: string, encryptedTokens: string, metadata?: Record<string, unknown>) {
    await getDb()
      .update(schema.connections)
      .set({
        encryptedTokens,
        metadata: metadata ?? {},
        status: 'active',
        updatedAt: new Date(),
      })
      .where(eq(schema.connections.id, id));
  }

  async findActiveByConnectorType(connector: 'linear' | 'microsoft-todo' | 'google-calendar') {
    return getDb().query.connections.findMany({
      where: and(
        eq(schema.connections.connector, connector),
        eq(schema.connections.status, 'active'),
      ),
    });
  }

  async updateMetadata(id: string, metadata: Record<string, unknown>) {
    await getDb()
      .update(schema.connections)
      .set({ metadata, updatedAt: new Date() })
      .where(eq(schema.connections.id, id));
  }

  async disconnect(id: string) {
    await getDb()
      .update(schema.connections)
      .set({
        encryptedTokens: null,
        status: 'disconnected',
        updatedAt: new Date(),
      })
      .where(eq(schema.connections.id, id));
  }

  async create(params: {
    userId: string;
    connector: 'linear' | 'microsoft-todo' | 'google-calendar';
    status?: 'active' | 'paused' | 'unhealthy' | 'disconnected';
    metadata?: Record<string, unknown>;
  }) {
    const [row] = await getDb()
      .insert(schema.connections)
      .values({
        userId: params.userId,
        connector: params.connector,
        status: params.status ?? 'active',
        metadata: params.metadata ?? {},
      })
      .returning();
    return row;
  }
}

export class SourceRecordRepository {
  async findByConnection(connectionId: string, limit = 20) {
    return getDb().query.sourceRecords.findMany({
      where: eq(schema.sourceRecords.connectionId, connectionId),
      orderBy: [desc(schema.sourceRecords.fetchedAt)],
      limit,
    });
  }

  async countByConnection(connectionId: string): Promise<number> {
    const rows = await getDb().query.sourceRecords.findMany({
      where: eq(schema.sourceRecords.connectionId, connectionId),
      columns: { id: true },
    });
    return rows.length;
  }
}

export class SyncLinkRepository {
  async findByWorkItem(workItemId: string) {
    return getDb().query.syncLinks.findMany({
      where: eq(schema.syncLinks.workItemId, workItemId),
    });
  }

  async upsert(link: {
    workItemId: string;
    sourceConnectionId: string;
    targetConnectionId: string;
    targetExternalId: string;
    linkType: string;
  }) {
    const existing = await getDb().query.syncLinks.findFirst({
      where: and(
        eq(schema.syncLinks.workItemId, link.workItemId),
        eq(schema.syncLinks.targetConnectionId, link.targetConnectionId),
      ),
    });

    if (existing) {
      await getDb()
        .update(schema.syncLinks)
        .set({
          targetExternalId: link.targetExternalId,
          lastSyncedAt: new Date(),
        })
        .where(eq(schema.syncLinks.id, existing.id));
      return existing.id;
    }

    const [row] = await getDb().insert(schema.syncLinks).values(link).returning();
    return row.id;
  }
}

export class AuditRepository {
  async log(userId: string, eventType: string, payload: unknown, correlationId?: string) {
    await getDb().insert(schema.auditLogs).values({
      userId,
      eventType,
      payload,
      correlationId,
    });
  }

  async listForUser(userId: string, limit = 50) {
    return getDb().query.auditLogs.findMany({
      where: eq(schema.auditLogs.userId, userId),
      orderBy: [desc(schema.auditLogs.createdAt)],
      limit,
    });
  }
}

export class UserPreferenceRepository {
  async findRelevant(userId: string, tags: string[] = [], limit = 10) {
    const prefs = await getDb().query.userPreferences.findMany({
      where: eq(schema.userPreferences.userId, userId),
      orderBy: [desc(schema.userPreferences.weight), desc(schema.userPreferences.updatedAt)],
      limit: limit * 2,
    });

    if (tags.length === 0) {
      return prefs.slice(0, limit);
    }

    return prefs
      .filter((pref) => {
        const prefTags = (pref.tags as string[]) ?? [];
        return prefTags.some((tag) => tags.includes(tag));
      })
      .slice(0, limit);
  }

  async upsert(preference: {
    userId: string;
    key: string;
    value: unknown;
    weight?: number;
    source: 'implicit' | 'explicit';
    tags?: string[];
  }) {
    const existing = await getDb().query.userPreferences.findFirst({
      where: and(
        eq(schema.userPreferences.userId, preference.userId),
        eq(schema.userPreferences.key, preference.key),
      ),
    });

    if (existing) {
      await getDb()
        .update(schema.userPreferences)
        .set({
          value: preference.value,
          weight: preference.weight ?? existing.weight + 0.1,
          tags: preference.tags ?? existing.tags,
          updatedAt: new Date(),
        })
        .where(eq(schema.userPreferences.id, existing.id));
      return existing.id;
    }

    const [row] = await getDb().insert(schema.userPreferences).values(preference).returning();
    return row.id;
  }
}

export class ExecutedActionRepository {
  async exists(idempotencyKey: string): Promise<boolean> {
    const row = await getDb().query.executedActions.findFirst({
      where: eq(schema.executedActions.idempotencyKey, idempotencyKey),
    });
    return !!row;
  }

  async record(action: {
    syncJobId: string;
    idempotencyKey: string;
    connector: string;
    actionType: string;
    targetExternalId?: string;
    payload: unknown;
  }) {
    await getDb().insert(schema.executedActions).values(action);
  }
}

export class EchoSuppressionRepository {
  async register(connectionId: string, externalId: string, syncGeneration: number, ttlMs = 120_000) {
    await getDb().insert(schema.echoSuppressions).values({
      connectionId,
      externalId,
      syncGeneration,
      expiresAt: new Date(Date.now() + ttlMs),
    });
  }
}

export class UserRepository {
  async findById(id: string) {
    return getDb().query.users.findFirst({ where: eq(schema.users.id, id) });
  }

  async findByEmail(email: string) {
    return getDb().query.users.findFirst({ where: eq(schema.users.email, email) });
  }

  async findByGoogleId(googleId: string) {
    return getDb().query.users.findFirst({ where: eq(schema.users.googleId, googleId) });
  }

  async findOrCreateFromGoogle(params: {
    googleId: string;
    email: string;
    timezone?: string;
  }) {
    const existingByGoogle = await this.findByGoogleId(params.googleId);
    if (existingByGoogle) {
      return existingByGoogle;
    }

    const existingByEmail = await this.findByEmail(params.email);
    if (existingByEmail) {
      const [updated] = await getDb()
        .update(schema.users)
        .set({
          googleId: params.googleId,
          updatedAt: new Date(),
        })
        .where(eq(schema.users.id, existingByEmail.id))
        .returning();
      return updated;
    }

    const [row] = await getDb()
      .insert(schema.users)
      .values({
        email: params.email,
        googleId: params.googleId,
        timezone: params.timezone ?? 'UTC',
      })
      .returning();
    return row;
  }
}

export class LearningRepository {
  async capturePostSyncEdit(params: {
    userId: string;
    workItemId: string;
    field: string;
    previousValue: unknown;
    newValue: unknown;
    source: 'implicit' | 'explicit';
  }) {
    const key = `edit.${params.field}`;
    const tags = [params.field, 'post_sync_edit'];
    const prefRepo = new UserPreferenceRepository();
    await prefRepo.upsert({
      userId: params.userId,
      key,
      value: {
        previousValue: params.previousValue,
        newValue: params.newValue,
        workItemId: params.workItemId,
      },
      source: params.source,
      tags,
      weight: 1.5,
    });
  }

  async inferWorkingHours(userId: string) {
    const logs = await getDb().query.auditLogs.findMany({
      where: and(
        eq(schema.auditLogs.userId, userId),
        eq(schema.auditLogs.eventType, 'execute.calendar_created'),
      ),
      orderBy: [desc(schema.auditLogs.createdAt)],
      limit: 100,
    });

    const hours: number[] = [];
    for (const log of logs) {
      const payload = log.payload as { start?: string };
      if (payload.start) {
        hours.push(new Date(payload.start).getHours());
      }
    }

    if (hours.length < 5) {
      return null;
    }

    hours.sort((a, b) => a - b);
    const start = hours[Math.floor(hours.length * 0.1)] ?? 9;
    const end = hours[Math.floor(hours.length * 0.9)] ?? 17;

    const prefRepo = new UserPreferenceRepository();
    await prefRepo.upsert({
      userId,
      key: 'schedule.working_hours',
      value: {
        start: `${String(start).padStart(2, '0')}:00`,
        end: `${String(end).padStart(2, '0')}:00`,
      },
      source: 'implicit',
      tags: ['schedule', 'working_hours'],
      weight: 2,
    });

    return { start, end };
  }
}
