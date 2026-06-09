import { Router } from 'express';
import { createQueue, QUEUE_NAMES } from '@planner/common';
import { AuditRepository, ConnectionRepository } from '@planner/db';
import {
  GoogleCalendarConnector,
  createConnectorRegistry,
  getAccessToken,
} from '@planner/connectors';
import type { AuthedRequest } from '../middleware/auth.js';

export function createWebhooksRouter(): Router {
  const router = Router();
  const registry = createConnectorRegistry();
  const connections = new ConnectionRepository();
  const audit = new AuditRepository();

  router.post('/:connector', async (req, res, next) => {
    try {
      const connectorId = req.params.connector;
      const connector = registry.get(connectorId);
      const webhookRequest = {
        headers: req.headers as Record<string, string | string[] | undefined>,
        body: req.body,
        rawBody: (req as typeof req & { rawBody?: string }).rawBody,
      };

      const connectionId = String(req.query.connectionId ?? req.headers['x-connection-id'] ?? '');
      const userId = String(req.query.userId ?? req.headers['x-user-id'] ?? '');

      if (!connectionId || !userId) {
        res.status(400).json({ error: 'connectionId and userId required' });
        return;
      }

      const connection = await connections.findById(connectionId);
      if (!connection || connection.userId !== userId) {
        res.status(404).json({ error: 'Connection not found' });
        return;
      }

      if (connection.status === 'paused') {
        res.status(200).json({ received: 0, paused: true });
        return;
      }

      const metadata = connection.metadata as { gcalWatch?: { channelToken?: string } };
      const expectedToken =
        connectorId === 'google-calendar' ? metadata.gcalWatch?.channelToken : undefined;

      if (connectorId === 'google-calendar') {
        const gcal = connector as GoogleCalendarConnector;
        if (!gcal.verifyWebhook(webhookRequest, expectedToken)) {
          res.status(401).json({ error: 'Invalid webhook signature' });
          return;
        }

        const resourceState = req.headers['x-goog-resource-state'];
        if (resourceState === 'sync') {
          res.status(200).json({ received: 0, sync: true });
          return;
        }

        const accessToken = await getAccessToken(connection.encryptedTokens, connections, connection.id);
        const updatedMin = (metadata as { lastSyncAt?: string }).lastSyncAt;
        const events = await gcal.fetchChangedEvents(accessToken, 'primary', updatedMin);
        const ingestQueue = createQueue(QUEUE_NAMES.INGEST);

        for (const event of events) {
          await ingestQueue.add(
            'ingest',
            {
              connectionId,
              connector: connectorId,
              externalId: event.id,
              eventType: 'updated',
              occurredAt: new Date(),
              payload: event,
              userId,
            },
            {
              jobId: `${connectionId}:${event.id}:updated`,
              removeOnComplete: 1000,
              removeOnFail: 5000,
            },
          );
        }

        await connections.upsertTokens(connection.id, connection.encryptedTokens!, {
          ...metadata,
          lastSyncAt: new Date().toISOString(),
        });

        res.status(200).json({ received: events.length });
        return;
      }

      if (!connector.verifyWebhook(webhookRequest)) {
        res.status(401).json({ error: 'Invalid webhook signature' });
        return;
      }

      const events = connector.parseWebhook(webhookRequest, connectionId, userId);
      const ingestQueue = createQueue(QUEUE_NAMES.INGEST);

      for (const event of events) {
        await ingestQueue.add('ingest', event, {
          jobId: `${event.connectionId}:${event.externalId}:${event.eventType}`,
          removeOnComplete: 1000,
          removeOnFail: 5000,
        });
      }

      await audit.log(userId, 'webhook.received', { connector: connectorId, count: events.length });
      res.status(200).json({ received: events.length });
    } catch (error) {
      next(error);
    }
  });

  return router;
}

export function createAuditRouter(): Router {
  const router = Router();
  const audit = new AuditRepository();

  router.get('/', async (req: AuthedRequest, res, next) => {
    try {
      const logs = await audit.listForUser(req.userId!);
      res.json(logs);
    } catch (error) {
      next(error);
    }
  });

  return router;
}
