import { randomUUID } from 'crypto';
import type { NormalizedEvent, PolicyContext, WorkItem } from '@planner/common';
import {
  parseConnectionSettings,
  passesLinearIssueFilter,
  type GoogleCalendarConnectionSettings,
  type LinearConnectionSettings,
  type MicrosoftTodoConnectionSettings,
} from '@planner/common';
import { createQueue, getConfig, QUEUE_NAMES, type PolicyJobData } from '@planner/common';
import {
  GoogleCalendarConnector,
  createConnectorRegistry,
  getAccessToken,
} from '@planner/connectors';
import {
  AuditRepository,
  ConnectionRepository,
  SyncJobRepository,
  SyncLinkRepository,
  UserPreferenceRepository,
  UserRepository,
  WorkItemRepository,
} from '@planner/db';
import { buildPolicyContext, PolicyService } from './policy.js';

export class IngestService {
  private registry = createConnectorRegistry();
  private connections = new ConnectionRepository();
  private workItems = new WorkItemRepository();
  private syncJobs = new SyncJobRepository();
  private audit = new AuditRepository();
  private policyQueue = createQueue(QUEUE_NAMES.POLICY);

  async processEvent(event: NormalizedEvent): Promise<void> {
    const connection = await this.connections.findById(event.connectionId);
    if (!connection || connection.status === 'paused') {
      return;
    }

    const settings = parseConnectionSettings(connection.connector, connection.metadata);
    if (!settings.readEnabled) {
      return;
    }

    if (connection.connector === 'linear') {
      const users = new UserRepository();
      const user = await users.findById(event.userId);
      const issue = (event.payload as { data?: Record<string, unknown> }).data ?? {};
      if (
        !passesLinearIssueFilter(
          issue,
          (settings as LinearConnectionSettings).issueFilter,
          user?.email,
        )
      ) {
        return;
      }
    }

    if (connection.connector === 'microsoft-todo') {
      const payload = event.payload as { list?: { id?: string } };
      const listId = payload.list?.id;
      const enabledListIds = (settings as MicrosoftTodoConnectionSettings).enabledListIds;
      if (listId && enabledListIds.length > 0 && !enabledListIds.includes(listId)) {
        return;
      }
    }

    const connector = this.registry.get(event.connector);
    const workItem = connector.toCanonical(
      { externalId: event.externalId, payload: event.payload },
      event.userId,
    );

    const { workItemId, isEcho } = await this.workItems.upsertFromEvent(event, workItem);
    if (isEcho || !workItemId) {
      await this.audit.log(event.userId, 'ingest.echo_suppressed', { event }, event.connectionId);
      return;
    }

    const correlationId = randomUUID();
    const syncJob = await this.syncJobs.create({
      userId: event.userId,
      connectionId: event.connectionId,
      workItemId,
      externalId: event.externalId,
      connector: event.connector,
      trigger: event.eventType,
      correlationId,
      payload: event.payload,
    });

    await this.audit.log(
      event.userId,
      'ingest.received',
      { event, syncJobId: syncJob.id },
      correlationId,
    );

    const jobData: PolicyJobData = {
      syncJobId: syncJob.id,
      userId: event.userId,
      workItemId,
      correlationId,
    };

    await this.policyQueue.add('policy', jobData, {
      jobId: `policy:${event.connectionId}:${event.externalId}`,
      delay: getConfig().POLICY_DEBOUNCE_MS,
      removeOnComplete: 1000,
      removeOnFail: 5000,
    });
  }
}

export class PolicyWorkerService {
  private connections = new ConnectionRepository();
  private workItems = new WorkItemRepository();
  private syncJobs = new SyncJobRepository();
  private syncLinks = new SyncLinkRepository();
  private userPreferences = new UserPreferenceRepository();
  private users = new UserRepository();
  private audit = new AuditRepository();
  private policyService = new PolicyService();
  private executeQueue = createQueue(QUEUE_NAMES.EXECUTE);

  async processPolicyJob(data: PolicyJobData): Promise<void> {
    await this.syncJobs.updateStatus(data.syncJobId, 'processing');

    const workItemRow = await this.workItems.findById(data.workItemId);
    const syncJob = await this.syncJobs.findById(data.syncJobId);
    if (!workItemRow || !syncJob) {
      throw new Error('Missing work item or sync job');
    }

    const user = await this.users.findById(data.userId);
    const linkedItems = await this.syncLinks.findByWorkItem(data.workItemId);
    const preferences = await this.userPreferences.findRelevant(
      data.userId,
      workItemRow.labels as string[],
    );

    const msConnection = await this.connections.findActiveByConnector(
      data.userId,
      'microsoft-todo',
    );
    const linearConnection = await this.connections.findActiveByConnector(data.userId, 'linear');
    const gcalConnection = await this.connections.findActiveByConnector(
      data.userId,
      'google-calendar',
    );

    const metadata = (msConnection?.metadata ?? {}) as {
      workListId?: string;
      personalListId?: string;
    };

    const msSettings = msConnection
      ? parseConnectionSettings('microsoft-todo', msConnection.metadata)
      : undefined;
    const linearSettings = linearConnection
      ? parseConnectionSettings('linear', linearConnection.metadata)
      : undefined;
    const gcalSettings = gcalConnection
      ? parseConnectionSettings('google-calendar', gcalConnection.metadata)
      : undefined;

    let calendarSummary: PolicyContext['calendarSummary'] = { busyBlocks: [] };
    if (gcalConnection?.encryptedTokens) {
      try {
        const accessToken = await getAccessToken(
          gcalConnection.encryptedTokens,
          this.connections,
          gcalConnection.id,
        );
        const gcal = new GoogleCalendarConnector();
        const now = new Date();
        const week = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
        calendarSummary.busyBlocks = await gcal.getFreeBusy(
          accessToken,
          now.toISOString(),
          week.toISOString(),
        );
      } catch {
        calendarSummary = { busyBlocks: [] };
      }
    }

    const workItem = this.toWorkItem(workItemRow);
    const context = await buildPolicyContext({
      userId: data.userId,
      timezone: user?.timezone ?? 'UTC',
      workingHours: user?.workingHours as PolicyContext['user']['workingHours'],
      trigger: {
        connector: syncJob.connector,
        eventType: syncJob.trigger as 'created' | 'updated' | 'deleted',
        workItem,
      },
      linkedItems: linkedItems as PolicyContext['linkedItems'],
      preferences: preferences as PolicyContext['preferences'],
      calendarSummary,
      listMapping: metadata,
      integrationSettings: {
        linear: linearSettings
          ? {
              writeEnabled: linearSettings.writeEnabled,
              estimateHours: (linearSettings as LinearConnectionSettings).estimateHours,
            }
          : undefined,
        microsoftTodo: msSettings
          ? { writeEnabled: msSettings.writeEnabled }
          : undefined,
        googleCalendar: gcalSettings
          ? {
              writeEnabled: gcalSettings.writeEnabled,
              scheduleTimeForTasks: (gcalSettings as GoogleCalendarConnectionSettings)
                .scheduleTimeForTasks,
            }
          : undefined,
      },
    });

    const decision = await this.policyService.decide(context);
    await this.audit.log(data.userId, 'policy.decided', decision, data.correlationId);

    await this.executeQueue.add(
      'execute',
      {
        syncJobId: data.syncJobId,
        userId: data.userId,
        workItemId: data.workItemId,
        correlationId: data.correlationId,
        sourceConnectionId: syncJob.connectionId,
        decision,
      },
      {
        removeOnComplete: 1000,
        removeOnFail: 5000,
      },
    );
  }

  private toWorkItem(
    row: NonNullable<Awaited<ReturnType<WorkItemRepository['findById']>>>,
  ): WorkItem {
    return {
      id: row.id,
      userId: row.userId,
      kind: row.kind,
      title: row.title,
      description: row.description,
      status: row.status,
      priority: row.priority as WorkItem['priority'],
      dueAt: row.dueAt?.toISOString() ?? null,
      scheduledStart: row.scheduledStart?.toISOString() ?? null,
      scheduledEnd: row.scheduledEnd?.toISOString() ?? null,
      domain: row.domain,
      labels: row.labels as string[],
      assignee: row.assignee,
      projectRef: row.projectRef,
      provenance: row.provenance as WorkItem['provenance'],
      metadata: row.metadata as Record<string, unknown>,
    };
  }
}
