import { Router, type NextFunction, type Response } from 'express';
import { verifyAuthToken } from '@planner/common';
import { ConnectionRepository } from '@planner/db';
import {
  GoogleCalendarConnector,
  MicrosoftTodoConnector,
  createConnectorRegistry,
  getAccessToken,
  registerGoogleCalendarWatchIfPossible,
  storeTokenSetForConnector,
  updateConnectionMetadata,
} from '@planner/connectors';
import type { AuthedRequest } from '../middleware/auth.js';
import { applyDefaultConnectionSettings } from './connections.js';

async function completeOAuthCallback(
  connectorId: string,
  code: string,
  stateRaw: string,
  frontendUrl: string,
): Promise<string> {
  const connections = new ConnectionRepository();
  const registry = createConnectorRegistry();
  const state = JSON.parse(Buffer.from(stateRaw, 'base64url').toString('utf8')) as {
    userId: string;
    connectionId: string;
  };

  const connector = registry.get(connectorId);
  const tokenSet = await connector.handleCallback(code);

  let connection = await connections.findById(state.connectionId);
  if (!connection) {
    connection = await connections.create({
      userId: state.userId,
      connector: connectorId as 'linear' | 'microsoft-todo' | 'google-calendar',
    });
  }

  await storeTokenSetForConnector(connections, connection.id, connectorId, tokenSet);

  const existingMetadata = (connection.metadata ?? {}) as Record<string, unknown>;
  await connections.updateMetadata(
    connection.id,
    applyDefaultConnectionSettings(
      connectorId as 'linear' | 'microsoft-todo' | 'google-calendar',
      existingMetadata,
    ),
  );

  if (connectorId === 'google-calendar') {
    await registerGoogleCalendarWatchIfPossible(connections, connection.id, state.userId);
  }

  if (connectorId === 'microsoft-todo') {
    const msConnector = new MicrosoftTodoConnector();
    const accessToken = await getAccessToken(
      (await connections.findById(connection.id))?.encryptedTokens,
      connections,
      connection.id,
    );
    const lists = await msConnector.fetchLists(accessToken);
    const workList = lists.find((list) => /work|job|office/i.test(list.displayName));
    const personalList = lists.find((list) => /personal|home|private/i.test(list.displayName));
    await updateConnectionMetadata(connections, connection.id, {
      workListId: workList?.id,
      personalListId: personalList?.id,
      availableLists: lists,
    });
  }

  return `${frontendUrl}/connections?connected=${connectorId}`;
}

export function createOAuthStartRouter(): Router {
  const router = Router();
  const registry = createConnectorRegistry();
  const connections = new ConnectionRepository();

  router.get('/:connector/start', async (req: AuthedRequest, res: Response, next: NextFunction) => {
    try {
      let userId = req.userId;
      if (!userId && req.query.token) {
        userId = verifyAuthToken(String(req.query.token)).sub;
      }
      if (!userId) {
        res.status(401).json({ error: 'Authentication required' });
        return;
      }

      const connectorId = String(req.params.connector);
      const connector = registry.get(connectorId);
      const connectorType = connectorId as 'linear' | 'microsoft-todo' | 'google-calendar';

      const existing = (await connections.findByUser(userId)).find(
        (row) => row.connector === connectorType,
      );

      let pending = existing;
      if (pending) {
        await connections.updateStatus(pending.id, 'disconnected');
        await connections.updateMetadata(pending.id, { status: 'pending_oauth' });
      } else {
        pending = await connections.create({
          userId,
          connector: connectorType,
          status: 'disconnected',
          metadata: { status: 'pending_oauth' },
        });
      }

      const state = Buffer.from(
        JSON.stringify({ userId, connectionId: pending.id }),
      ).toString('base64url');

      res.redirect(connector.getAuthUrl(state));
    } catch (error) {
      next(error);
    }
  });

  return router;
}

export function createOAuthCallbackRouter(frontendUrl: string): Router {
  const router = Router();

  router.get('/:connector/callback', async (req, res) => {
    try {
      const oauthError = req.query.error;
      if (oauthError) {
        const description = String(req.query.error_description ?? oauthError);
        res.redirect(
          `${frontendUrl}/connections?error=${encodeURIComponent(description)}`,
        );
        return;
      }

      const code = req.query.code;
      if (typeof code !== 'string' || !code) {
        res.redirect(
          `${frontendUrl}/connections?error=${encodeURIComponent('Authorization was cancelled or incomplete. Please try connecting again.')}`,
        );
        return;
      }

      const state = req.query.state;
      if (typeof state !== 'string' || !state) {
        res.redirect(
          `${frontendUrl}/connections?error=${encodeURIComponent('Invalid OAuth state. Please try connecting again.')}`,
        );
        return;
      }

      const redirectUrl = await completeOAuthCallback(
        req.params.connector,
        code,
        state,
        frontendUrl,
      );
      res.redirect(redirectUrl);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'OAuth connection failed';
      res.redirect(`${frontendUrl}/connections?error=${encodeURIComponent(message)}`);
    }
  });

  return router;
}
