import { z } from 'zod';
import type { WorkItem } from '../types/domain.js';
import { actionSchema } from '../types/domain.js';

export const capabilitySchema = z.enum([
  'read_tasks',
  'write_tasks',
  'read_calendar',
  'write_calendar',
  'webhooks',
  'polling',
]);

export type Capability = z.infer<typeof capabilitySchema>;

export const tokenSetSchema = z.object({
  accessToken: z.string(),
  refreshToken: z.string().optional(),
  expiresAt: z.coerce.date().optional(),
  scope: z.string().optional(),
  raw: z.record(z.unknown()).optional(),
});

export type TokenSet = z.infer<typeof tokenSetSchema>;

export type RemoteRecord = {
  externalId: string;
  payload: unknown;
  etag?: string | null;
};

export type ActionType = 'create' | 'update' | 'delete';

export type RemoteWrite = {
  method: 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  path: string;
  body?: unknown;
};

export type ExecuteResult = {
  externalId: string;
  etag?: string | null;
  raw?: unknown;
};

export type PollResult = {
  events: Array<{
    externalId: string;
    eventType: 'created' | 'updated' | 'deleted';
    payload: unknown;
    occurredAt: Date;
  }>;
  cursor?: string;
};

export type WebhookRequest = {
  headers: Record<string, string | string[] | undefined>;
  body: unknown;
  rawBody?: string;
};

export interface Connector {
  readonly id: string;
  readonly capabilities: Capability[];

  getAuthUrl(state: string): string;
  handleCallback(code: string): Promise<TokenSet>;

  verifyWebhook(request: WebhookRequest): boolean;
  parseWebhook(request: WebhookRequest, connectionId: string, userId: string): import('../types/domain.js').NormalizedEvent[];

  poll?(accessToken: string, cursor?: string): Promise<PollResult>;

  toCanonical(record: RemoteRecord, userId: string): WorkItem;
  fromCanonical(item: WorkItem, actionType: ActionType, params: Record<string, unknown>): RemoteWrite;

  execute(accessToken: string, action: z.infer<typeof actionSchema>): Promise<ExecuteResult>;
}

export class ConnectorRegistry {
  private connectors = new Map<string, Connector>();

  register(connector: Connector): void {
    this.connectors.set(connector.id, connector);
  }

  get(id: string): Connector {
    const connector = this.connectors.get(id);
    if (!connector) {
      throw new Error(`Connector not registered: ${id}`);
    }
    return connector;
  }

  list(): Connector[] {
    return [...this.connectors.values()];
  }

  has(id: string): boolean {
    return this.connectors.has(id);
  }
}

export const connectorActionParamsSchema = z.discriminatedUnion('connector', [
  z.object({
    connector: z.literal('linear'),
    type: z.enum(['create', 'update', 'delete', 'noop']),
    params: z.object({
      issueId: z.string().optional(),
      title: z.string().optional(),
      description: z.string().optional(),
      stateId: z.string().optional(),
      comment: z.string().optional(),
    }),
  }),
  z.object({
    connector: z.literal('microsoft-todo'),
    type: z.enum(['create', 'update', 'delete', 'noop']),
    params: z.object({
      listId: z.string().optional(),
      taskId: z.string().optional(),
      title: z.string().optional(),
      dueDateTime: z.string().optional(),
      status: z.enum(['notStarted', 'completed']).optional(),
      listKind: z.enum(['work', 'personal']).optional(),
    }),
  }),
  z.object({
    connector: z.literal('google-calendar'),
    type: z.enum(['create', 'update', 'delete', 'noop']),
    params: z.object({
      calendarId: z.string().optional(),
      eventId: z.string().optional(),
      title: z.string().optional(),
      start: z.string().optional(),
      end: z.string().optional(),
      description: z.string().optional(),
    }),
  }),
]);

export type ConnectorActionParams = z.infer<typeof connectorActionParamsSchema>;
