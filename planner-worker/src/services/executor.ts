import {
  buildIdempotencyKey,
  parseConnectionSettings,
  type Action,
  type GoogleCalendarConnectionSettings,
  type PolicyDecision,
  type Provenance,
} from '@planner/common';
import {
  AuditRepository,
  ConnectionRepository,
  EchoSuppressionRepository,
  ExecutedActionRepository,
  SyncJobRepository,
  SyncLinkRepository,
  WorkItemRepository,
} from '@planner/db';
import { GoogleCalendarConnector, MicrosoftTodoConnector, createConnectorRegistry, getAccessToken } from '@planner/connectors';
import { bumpWorkItemProvenance } from '../jobs/maintenance.js';

export class ExecutorService {
  private registry = createConnectorRegistry();
  private connections = new ConnectionRepository();
  private syncLinks = new SyncLinkRepository();
  private executedActions = new ExecutedActionRepository();
  private echoSuppressions = new EchoSuppressionRepository();
  private workItems = new WorkItemRepository();
  private syncJobs = new SyncJobRepository();
  private audit = new AuditRepository();

  async execute(params: {
    syncJobId: string;
    userId: string;
    workItemId: string;
    sourceConnectionId: string;
    correlationId: string;
    decision: PolicyDecision;
  }): Promise<void> {
    const workItemRow = await this.workItems.findById(params.workItemId);
    if (!workItemRow) {
      throw new Error(`Work item not found: ${params.workItemId}`);
    }

    const sortedActions = [...params.decision.actions].sort((a, b) => {
      const order = { create: 0, update: 1, noop: 2, delete: 3 };
      return order[a.type] - order[b.type];
    });

    let failures = 0;

    for (const action of sortedActions) {
      if (action.type === 'noop') {
        continue;
      }

      const connection = await this.connections.findActiveByConnector(
        params.userId,
        action.connector,
      );
      if (!connection) {
        failures++;
        continue;
      }

      const settings = parseConnectionSettings(connection.connector, connection.metadata);
      if (!settings.writeEnabled) {
        continue;
      }

      if (
        action.connector === 'google-calendar' &&
        action.type === 'create' &&
        !(settings as GoogleCalendarConnectionSettings).scheduleTimeForTasks
      ) {
        continue;
      }

      const stableFacet = `${params.workItemId}:${action.connector}:${action.type}`;
      const idempotencyKey = buildIdempotencyKey(
        params.userId,
        action.type,
        connection.id,
        stableFacet,
      );

      if (await this.executedActions.exists(idempotencyKey)) {
        continue;
      }

      try {
        const accessToken = await getAccessToken(connection.encryptedTokens, this.connections, connection.id);
        const connector = this.registry.get(action.connector);

        if (action.connector === 'microsoft-todo' && action.type === 'create') {
          const msConnector = this.registry.get('microsoft-todo') as MicrosoftTodoConnector;
          const lists = await msConnector.fetchLists(accessToken);
          const metadata = connection.metadata as {
            workListId?: string;
            personalListId?: string;
          };
          const listKind =
            (action.params.listKind as 'work' | 'personal') ??
            (params.decision.classification.domain === 'personal' ? 'personal' : 'work');
          action.params.listId = msConnector.resolveListId(lists, metadata, listKind);
        }

        if (
          action.connector === 'google-calendar' &&
          action.type === 'create' &&
          params.decision.schedule
        ) {
          action.params.start = params.decision.schedule.start;
          action.params.end = params.decision.schedule.end;
        }

        const fullAction: Action = {
          connector: action.connector,
          type: action.type,
          connectionId: connection.id,
          params: action.params,
          idempotencyKey,
        };

        const result = await connector.execute(accessToken, fullAction);

        await this.executedActions.record({
          syncJobId: params.syncJobId,
          idempotencyKey,
          connector: action.connector,
          actionType: action.type,
          targetExternalId: result.externalId,
          payload: action.params,
        });

        await this.syncLinks.upsert({
          workItemId: params.workItemId,
          sourceConnectionId: params.sourceConnectionId,
          targetConnectionId: connection.id,
          targetExternalId: result.externalId,
          linkType: action.connector === 'google-calendar' ? 'calendar_block' : 'task',
        });

        const provenance = workItemRow.provenance as Provenance;
        const nextGeneration = provenance.syncGeneration + 1;
        await this.echoSuppressions.register(
          connection.id,
          result.externalId,
          nextGeneration,
        );

        await this.audit.log(
          params.userId,
          action.connector === 'google-calendar'
            ? 'execute.calendar_created'
            : 'execute.task_created',
          {
            connector: action.connector,
            externalId: result.externalId,
            start: action.params.start,
            end: action.params.end,
          },
          params.correlationId,
        );
      } catch (error) {
        failures++;
        await this.audit.log(
          params.userId,
          'execute.failed',
          { connector: action.connector, error: String(error) },
          params.correlationId,
        );
      }
    }

    await this.syncJobs.updateStatus(
      params.syncJobId,
      failures > 0 && failures < sortedActions.length
        ? 'partial'
        : failures > 0
          ? 'failed'
          : 'completed',
      { policyDecision: params.decision },
    );

    const provenance = workItemRow.provenance as { syncGeneration: number };
    await bumpWorkItemProvenance(params.workItemId, provenance.syncGeneration + 1);
  }
}
