import { randomUUID } from 'crypto';
import { getConfig, isPublicWebhookHttps } from '@planner/common';
import { GoogleCalendarConnector, getAccessToken, updateConnectionMetadata } from '@planner/connectors';
import type { ConnectionRepository } from '@planner/db';

export function googleCalendarWebhookUrl(connectionId: string, userId: string): string {
  return `${getConfig().PUBLIC_WEBHOOK_BASE_URL}/webhooks/google-calendar?connectionId=${connectionId}&userId=${userId}`;
}

export async function registerGoogleCalendarWatchIfPossible(
  connections: ConnectionRepository,
  connectionId: string,
  userId: string,
): Promise<{ mode: 'webhook' | 'poll'; warning?: string }> {
  const gcal = new GoogleCalendarConnector();
  const connection = await connections.findById(connectionId);
  const accessToken = await getAccessToken(connection?.encryptedTokens, connections, connectionId);

  if (!isPublicWebhookHttps()) {
    const warning =
      'Google Calendar push notifications require HTTPS. Using polling instead. Point PUBLIC_WEBHOOK_BASE_URL at an https URL (e.g. ngrok) for instant calendar updates.';
    console.warn(warning);
    await updateConnectionMetadata(connections, connectionId, {
      syncMode: 'poll',
      lastSyncAt: new Date().toISOString(),
      gcalWatchWarning: warning,
    });
    return { mode: 'poll', warning };
  }

  try {
    const channelId = randomUUID();
    const channelToken = randomUUID();
    const watch = await gcal.registerWatch(
      accessToken,
      'primary',
      channelId,
      googleCalendarWebhookUrl(connectionId, userId),
      channelToken,
    );
    await updateConnectionMetadata(connections, connectionId, {
      syncMode: 'webhook',
      gcalWatch: {
        channelId,
        channelToken,
        resourceId: watch.resourceId,
        expiration: watch.expiration,
      },
      lastSyncAt: new Date().toISOString(),
      gcalWatchWarning: null,
    });
    return { mode: 'webhook' };
  } catch (error) {
    const warning = `Google Calendar watch registration failed: ${error instanceof Error ? error.message : String(error)}. Falling back to polling.`;
    console.warn(warning);
    await updateConnectionMetadata(connections, connectionId, {
      syncMode: 'poll',
      lastSyncAt: new Date().toISOString(),
      gcalWatchWarning: warning,
    });
    return { mode: 'poll', warning };
  }
}
