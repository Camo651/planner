import { Router } from 'express';
import {
  defaultSettingsForConnector,
  mergeConnectionSettings,
  parseConnectionSettings,
} from '@planner/common';
import { ConnectionRepository, SourceRecordRepository, WorkItemRepository } from '@planner/db';
import { LinearConnector, MicrosoftTodoConnector, getAccessToken } from '@planner/connectors';
import type { AuthedRequest } from '../middleware/auth.js';

function formatPreviewItem(
  connector: string,
  rawPayload: unknown,
  workItem?: {
    title: string;
    status: string;
    assignee: string | null;
    domain: string;
    metadata: unknown;
    scheduledStart: Date | null;
    scheduledEnd: Date | null;
  },
) {
  const base = {
    title: workItem?.title ?? 'Unknown',
    status: workItem?.status ?? 'unknown',
    summary: {} as Record<string, string | number | null>,
  };

  if (connector === 'linear') {
    const payload = rawPayload as {
      data?: {
        title?: string;
        state?: { name?: string };
        assignee?: { name?: string; email?: string };
        team?: { name?: string };
        estimate?: number;
        priority?: number;
        url?: string;
      };
    };
    const issue = payload.data;
    base.title = issue?.title ?? base.title;
    base.summary = {
      state: issue?.state?.name ?? null,
      assignee: issue?.assignee?.name ?? issue?.assignee?.email ?? workItem?.assignee ?? null,
      team: issue?.team?.name ?? null,
      estimate: issue?.estimate ?? null,
      priority: issue?.priority ?? null,
    };
  }

  if (connector === 'microsoft-todo') {
    const payload = rawPayload as {
      task?: { title?: string; status?: string; importance?: string };
      list?: { displayName?: string };
    };
    base.title = payload.task?.title ?? base.title;
    base.summary = {
      list: payload.list?.displayName ?? String((workItem?.metadata as { listName?: string })?.listName ?? ''),
      taskStatus: payload.task?.status ?? workItem?.status ?? null,
      importance: payload.task?.importance ?? null,
    };
  }

  if (connector === 'google-calendar') {
    const payload = rawPayload as {
      summary?: string;
      status?: string;
      start?: { dateTime?: string; date?: string };
      end?: { dateTime?: string; date?: string };
    };
    base.title = payload.summary ?? base.title;
    base.summary = {
      eventStatus: payload.status ?? workItem?.status ?? null,
      start: payload.start?.dateTime ?? payload.start?.date ?? workItem?.scheduledStart?.toISOString() ?? null,
      end: payload.end?.dateTime ?? payload.end?.date ?? workItem?.scheduledEnd?.toISOString() ?? null,
    };
  }

  return base;
}

export function createConnectionsRouter(): Router {
  const router = Router();
  const connections = new ConnectionRepository();
  const sourceRecords = new SourceRecordRepository();
  const workItems = new WorkItemRepository();

  router.get('/', async (req: AuthedRequest, res, next) => {
    try {
      const rows = await connections.findByUser(req.userId!);
      res.json(
        rows.map((row) => ({
          id: row.id,
          connector: row.connector,
          status: row.status,
          metadata: row.metadata,
          settings: parseConnectionSettings(row.connector, row.metadata),
          createdAt: row.createdAt,
          updatedAt: row.updatedAt,
        })),
      );
    } catch (error) {
      next(error);
    }
  });

  router.get('/:id/preview', async (req: AuthedRequest, res, next) => {
    try {
      const id = String(req.params.id);
      const connection = await connections.findById(id);
      if (!connection || connection.userId !== req.userId) {
        res.status(404).json({ error: 'Connection not found' });
        return;
      }

      const records = await sourceRecords.findByConnection(id, 20);
      const total = await sourceRecords.countByConnection(id);
      const items = [];

      for (const record of records) {
        const workItem = record.workItemId ? await workItems.findById(record.workItemId) : undefined;
        items.push({
          id: record.id,
          externalId: record.externalId,
          fetchedAt: record.fetchedAt,
          ...formatPreviewItem(connection.connector, record.rawPayload, workItem ?? undefined),
        });
      }

      res.json({ total, items });
    } catch (error) {
      next(error);
    }
  });

  router.post('/:id/pause', async (req: AuthedRequest, res, next) => {
    try {
      const id = String(req.params.id);
      const connection = await connections.findById(id);
      if (!connection || connection.userId !== req.userId) {
        res.status(404).json({ error: 'Connection not found' });
        return;
      }
      await connections.updateStatus(id, 'paused');
      res.json({ ok: true });
    } catch (error) {
      next(error);
    }
  });

  router.post('/:id/resume', async (req: AuthedRequest, res, next) => {
    try {
      const id = String(req.params.id);
      const connection = await connections.findById(id);
      if (!connection || connection.userId !== req.userId) {
        res.status(404).json({ error: 'Connection not found' });
        return;
      }
      await connections.updateStatus(id, 'active');
      res.json({ ok: true });
    } catch (error) {
      next(error);
    }
  });

  router.post('/:id/disconnect', async (req: AuthedRequest, res, next) => {
    try {
      const id = String(req.params.id);
      const connection = await connections.findById(id);
      if (!connection || connection.userId !== req.userId) {
        res.status(404).json({ error: 'Connection not found' });
        return;
      }
      await connections.disconnect(id);
      res.json({ ok: true });
    } catch (error) {
      next(error);
    }
  });

  router.patch('/:id/settings', async (req: AuthedRequest, res, next) => {
    try {
      const id = String(req.params.id);
      const connection = await connections.findById(id);
      if (!connection || connection.userId !== req.userId) {
        res.status(404).json({ error: 'Connection not found' });
        return;
      }

      const settings = mergeConnectionSettings(
        connection.connector,
        connection.metadata,
        req.body as Record<string, unknown>,
      );

      const metadata = {
        ...(connection.metadata as Record<string, unknown>),
        settings,
      };

      await connections.updateMetadata(id, metadata);
      res.json({ ok: true, settings });
    } catch (error) {
      next(error);
    }
  });

  router.patch('/:id/metadata', async (req: AuthedRequest, res, next) => {
    try {
      const id = String(req.params.id);
      const connection = await connections.findById(id);
      if (!connection || connection.userId !== req.userId) {
        res.status(404).json({ error: 'Connection not found' });
        return;
      }

      const metadata = {
        ...(connection.metadata as Record<string, unknown>),
        ...req.body,
      };

      await connections.updateMetadata(id, metadata);
      res.json({ ok: true, metadata });
    } catch (error) {
      next(error);
    }
  });

  router.get('/:id/linear-filters', async (req: AuthedRequest, res, next) => {
    try {
      const id = String(req.params.id);
      const connection = await connections.findById(id);
      if (!connection || connection.userId !== req.userId) {
        res.status(404).json({ error: 'Connection not found' });
        return;
      }

      if (connection.connector !== 'linear') {
        res.status(400).json({ error: 'Linear filter discovery only supported for Linear connections' });
        return;
      }

      if (!connection.encryptedTokens) {
        res.status(400).json({ error: 'Connection is not authorized yet' });
        return;
      }

      const accessToken = await getAccessToken(connection.encryptedTokens, connections, connection.id);
      const linearConnector = new LinearConnector();
      const filters = await linearConnector.fetchFilterOptions(accessToken);
      await connections.updateMetadata(id, {
        ...(connection.metadata as Record<string, unknown>),
        availableLinearFilters: filters,
      });
      res.json(filters);
    } catch (error) {
      next(error);
    }
  });

  router.get('/:id/lists', async (req: AuthedRequest, res, next) => {
    try {
      const id = String(req.params.id);
      const connection = await connections.findById(id);
      if (!connection || connection.userId !== req.userId) {
        res.status(404).json({ error: 'Connection not found' });
        return;
      }

      if (connection.connector !== 'microsoft-todo') {
        res.status(400).json({ error: 'List discovery only supported for Microsoft To Do' });
        return;
      }

      if (!connection.encryptedTokens) {
        res.status(400).json({ error: 'Connection is not authorized yet' });
        return;
      }

      const accessToken = await getAccessToken(connection.encryptedTokens, connections, connection.id);
      const msConnector = new MicrosoftTodoConnector();
      const lists = await msConnector.fetchLists(accessToken);
      await connections.updateMetadata(id, {
        ...(connection.metadata as Record<string, unknown>),
        availableLists: lists,
      });
      res.json({ lists });
    } catch (error) {
      next(error);
    }
  });

  return router;
}

export function applyDefaultConnectionSettings(
  connector: 'linear' | 'microsoft-todo' | 'google-calendar',
  metadata: Record<string, unknown>,
): Record<string, unknown> {
  if ((metadata.settings as unknown) !== undefined) {
    return metadata;
  }
  switch (connector) {
    case 'linear':
      return { ...metadata, settings: defaultSettingsForConnector('linear') };
    case 'microsoft-todo':
      return { ...metadata, settings: defaultSettingsForConnector('microsoft-todo') };
    case 'google-calendar':
      return { ...metadata, settings: defaultSettingsForConnector('google-calendar') };
  }
}
