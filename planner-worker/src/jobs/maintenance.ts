import { isPublicWebhookHttps, parseConnectionSettings, type MicrosoftTodoConnectionSettings } from '@planner/common';
import { ConnectionRepository, WorkItemRepository } from '@planner/db';
import {
  GoogleCalendarConnector,
  getAccessToken,
  registerGoogleCalendarWatchIfPossible,
  updateConnectionMetadata,
} from '@planner/connectors';
import { IngestService } from '../services/ingest.js';

export async function refreshExpiringTokens(): Promise<void> {
  const connections = new ConnectionRepository();
  const active = [
    ...(await connections.findActiveByConnectorType('microsoft-todo')),
    ...(await connections.findActiveByConnectorType('google-calendar')),
  ];

  for (const connection of active) {
    if (!connection.encryptedTokens) {
      continue;
    }
    try {
      await getAccessToken(connection.encryptedTokens, connections, connection.id);
    } catch (error) {
      console.error(`Token refresh failed for ${connection.id}:`, error);
      await connections.updateStatus(connection.id, 'unhealthy');
    }
  }
}

export async function renewGoogleCalendarWatches(): Promise<void> {
  if (!isPublicWebhookHttps()) {
    return;
  }

  const connections = new ConnectionRepository();
  const active = await connections.findActiveByConnectorType('google-calendar');

  for (const connection of active) {
    const metadata = connection.metadata as {
      syncMode?: string;
      gcalWatch?: { expiration?: string };
    };

    if (metadata.syncMode === 'poll') {
      continue;
    }

    const expiration = metadata.gcalWatch?.expiration
      ? Number(metadata.gcalWatch.expiration)
      : 0;

    if (expiration > Date.now() + 24 * 60 * 60 * 1000) {
      continue;
    }

    try {
      await registerGoogleCalendarWatchIfPossible(
        connections,
        connection.id,
        connection.userId,
      );
    } catch (error) {
      console.error(`GCal watch renewal failed for ${connection.id}:`, error);
    }
  }
}

export async function pollGoogleCalendar(
  connectionRepo: ConnectionRepository,
  ingestService: IngestService,
): Promise<void> {
  const gcal = new GoogleCalendarConnector();
  const activeConnections = await connectionRepo.findActiveByConnectorType('google-calendar');

  for (const connection of activeConnections) {
    if (!connection.encryptedTokens) {
      continue;
    }

    try {
      const metadata = connection.metadata as { lastSyncAt?: string; syncMode?: string };
      const accessToken = await getAccessToken(
        connection.encryptedTokens,
        connectionRepo,
        connection.id,
      );
      const events = await gcal.fetchChangedEvents(
        accessToken,
        'primary',
        metadata.lastSyncAt,
      );

      for (const event of events) {
        await ingestService.processEvent({
          connectionId: connection.id,
          connector: 'google-calendar',
          externalId: event.id,
          eventType: event.status === 'cancelled' ? 'deleted' : 'updated',
          occurredAt: new Date(),
          payload: event,
          userId: connection.userId,
        });
      }

      await updateConnectionMetadata(connectionRepo, connection.id, {
        lastSyncAt: new Date().toISOString(),
      });
    } catch (error) {
      console.error(`Google Calendar poll failed for ${connection.id}:`, error);
    }
  }
}

export async function pollMicrosoftTodo(
  connectionRepo: ConnectionRepository,
  ingestService: IngestService,
): Promise<void> {
  const { MicrosoftTodoConnector } = await import('@planner/connectors');
  const msConnector = new MicrosoftTodoConnector();
  const activeConnections = await connectionRepo.findActiveByConnectorType('microsoft-todo');

  for (const connection of activeConnections) {
    if (!connection.encryptedTokens) {
      continue;
    }

    try {
      const settings = parseConnectionSettings('microsoft-todo', connection.metadata);
      const enabledListIds = (settings as MicrosoftTodoConnectionSettings).enabledListIds;
      const accessToken = await getAccessToken(
        connection.encryptedTokens,
        connectionRepo,
        connection.id,
      );
      const metadata = connection.metadata as { deltaCursors?: Record<string, string> };
      const result = await msConnector.poll(
        accessToken,
        JSON.stringify(metadata.deltaCursors ?? {}),
        enabledListIds,
      );

      for (const event of result.events) {
        await ingestService.processEvent({
          connectionId: connection.id,
          connector: 'microsoft-todo',
          externalId: event.externalId,
          eventType: event.eventType,
          occurredAt: event.occurredAt,
          payload: event.payload,
          userId: connection.userId,
        });
      }

      if (result.cursor) {
        await updateConnectionMetadata(connectionRepo, connection.id, {
          deltaCursors: JSON.parse(result.cursor) as Record<string, string>,
          lastPollAt: new Date().toISOString(),
        });
      }
    } catch (error) {
      console.error(`MS To Do poll failed for ${connection.id}:`, error);
    }
  }
}

export async function bumpWorkItemProvenance(workItemId: string, syncGeneration: number): Promise<void> {
  const workItems = new WorkItemRepository();
  const row = await workItems.findById(workItemId);
  if (!row) {
    return;
  }
  const provenance = row.provenance as {
    originConnector: string;
    originExternalId: string;
    lastModifiedBy: string;
    syncGeneration: number;
  };
  await workItems.updateProvenance(workItemId, {
    ...provenance,
    lastModifiedBy: 'system',
    syncGeneration: syncGeneration,
  });
}
