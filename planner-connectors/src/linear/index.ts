import { createHmac, timingSafeEqual } from 'crypto';
import {
  type Action,
  type Capability,
  type Connector,
  type ExecuteResult,
  type NormalizedEvent,
  type RemoteRecord,
  type RemoteWrite,
  type TokenSet,
  type WebhookRequest,
  type WorkItem,
  getConfig,
} from '@planner/common';

type LinearIssue = {
  id: string;
  title: string;
  description?: string;
  priority?: number;
  estimate?: number;
  state?: { name: string; type: string };
  assignee?: { id: string; name: string; email: string };
  team?: { name: string };
  dueDate?: string;
  url?: string;
  labels?: Array<{ name: string }>;
};

type LinearWebhookPayload = {
  action: string;
  type: string;
  data: LinearIssue & { id: string };
  updatedFrom?: Record<string, unknown>;
  url?: string;
};

export type LinearFilterOptions = {
  teams: Array<{ id: string; name: string }>;
  states: Array<{ id: string; name: string; teamId: string; teamName: string }>;
  labels: Array<{ id: string; name: string }>;
  priorities: Array<{ value: number; label: string }>;
};

const LINEAR_PRIORITIES: LinearFilterOptions['priorities'] = [
  { value: 0, label: 'No priority' },
  { value: 1, label: 'Urgent' },
  { value: 2, label: 'High' },
  { value: 3, label: 'Medium' },
  { value: 4, label: 'Low' },
];

export class LinearConnector implements Connector {
  readonly id = 'linear';
  readonly capabilities: Capability[] = ['read_tasks', 'write_tasks', 'webhooks'];

  getAuthUrl(state: string): string {
    const config = getConfig();
    const params = new URLSearchParams({
      client_id: config.LINEAR_CLIENT_ID ?? '',
      redirect_uri: `${config.PUBLIC_WEBHOOK_BASE_URL}/oauth/linear/callback`,
      response_type: 'code',
      scope: 'read,write,issues:create',
      state,
    });
    return `https://linear.app/oauth/authorize?${params.toString()}`;
  }

  async handleCallback(code: string): Promise<TokenSet> {
    const config = getConfig();
    const response = await fetch('https://api.linear.app/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: config.LINEAR_CLIENT_ID ?? '',
        client_secret: config.LINEAR_CLIENT_SECRET ?? '',
        redirect_uri: `${config.PUBLIC_WEBHOOK_BASE_URL}/oauth/linear/callback`,
        code,
      }),
    });

    if (!response.ok) {
      throw new Error(`Linear OAuth failed: ${await response.text()}`);
    }

    const data = (await response.json()) as {
      access_token: string;
      expires_in?: number;
      scope?: string;
    };

    return {
      accessToken: data.access_token,
      expiresAt: data.expires_in ? new Date(Date.now() + data.expires_in * 1000) : undefined,
      scope: data.scope,
    };
  }

  verifyWebhook(request: WebhookRequest): boolean {
    const secret = getConfig().LINEAR_WEBHOOK_SECRET;
    if (!secret) {
      return false;
    }

    const signature = request.headers['linear-signature'];
    if (!signature || Array.isArray(signature) || !request.rawBody) {
      return false;
    }

    const expected = createHmac('sha256', secret).update(request.rawBody).digest('hex');
    try {
      return timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
    } catch {
      return false;
    }
  }

  parseWebhook(request: WebhookRequest, connectionId: string, userId: string): NormalizedEvent[] {
    const payload = request.body as LinearWebhookPayload;
    if (payload.type !== 'Issue') {
      return [];
    }

    const eventType =
      payload.action === 'create'
        ? 'created'
        : payload.action === 'remove'
          ? 'deleted'
          : 'updated';

    return [
      {
        connectionId,
        connector: this.id,
        externalId: payload.data.id,
        eventType,
        occurredAt: new Date(),
        payload,
        userId,
      },
    ];
  }

  toCanonical(record: RemoteRecord, userId: string): WorkItem {
    const issue = this.extractIssue(record.payload);
    const stateName = issue.state?.name?.toLowerCase() ?? 'open';
    const status =
      stateName.includes('done') || stateName.includes('complete')
        ? 'done'
        : stateName.includes('progress')
          ? 'in_progress'
          : stateName.includes('cancel')
            ? 'cancelled'
            : 'open';

    return {
      userId,
      kind: 'issue',
      title: issue.title,
      description: issue.description ?? null,
      status,
      priority: this.mapPriority(issue.priority),
      dueAt: issue.dueDate ? new Date(issue.dueDate).toISOString() : null,
      domain: 'work',
      labels: issue.labels?.map((label) => label.name).filter(Boolean) ?? [],
      assignee: issue.assignee?.email ?? issue.assignee?.name ?? null,
      projectRef: issue.team?.name ?? null,
      provenance: {
        originConnector: this.id,
        originExternalId: issue.id,
        lastModifiedBy: 'user',
        syncGeneration: 0,
      },
      metadata: { url: issue.url, estimate: issue.estimate ?? null },
    };
  }

  fromCanonical(item: WorkItem, actionType: 'create' | 'update' | 'delete', params: Record<string, unknown>): RemoteWrite {
    if (actionType === 'delete') {
      return { method: 'POST', path: '/graphql', body: { query: 'mutation { issueDelete(id: "' + params.issueId + '") { success } }' } };
    }

    return {
      method: 'POST',
      path: '/graphql',
      body: {
        query: `
          mutation Comment($issueId: String!, $body: String!) {
            commentCreate(input: { issueId: $issueId, body: $body }) { success }
          }
        `,
        variables: {
          issueId: params.issueId ?? item.provenance.originExternalId,
          body: params.comment ?? `Synced from planner: ${item.title}`,
        },
      },
    };
  }

  async execute(accessToken: string, action: Action): Promise<ExecuteResult> {
    const write = this.fromCanonical(
      {
        userId: '',
        kind: 'issue',
        title: String(action.params.title ?? ''),
        status: 'open',
        priority: 'none',
        domain: 'work',
        labels: [],
        provenance: {
          originConnector: this.id,
          originExternalId: String(action.params.issueId ?? ''),
          lastModifiedBy: 'system',
          syncGeneration: 1,
        },
        metadata: {},
      },
      action.type === 'delete' ? 'delete' : 'update',
      action.params,
    );

    const response = await fetch(`https://api.linear.app${write.path}`, {
      method: write.method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(write.body),
    });

    if (!response.ok) {
      throw new Error(`Linear execute failed: ${await response.text()}`);
    }

    return {
      externalId: String(action.params.issueId ?? action.idempotencyKey),
      raw: await response.json(),
    };
  }

  async fetchFilterOptions(accessToken: string): Promise<LinearFilterOptions> {
    const query = `
      query PlannerLinearFilterOptions {
        teams {
          nodes {
            id
            name
            states {
              nodes {
                id
                name
              }
            }
          }
        }
        issueLabels {
          nodes {
            id
            name
          }
        }
      }
    `;

    const data = await this.graphql<{
      teams: {
        nodes: Array<{
          id: string;
          name: string;
          states: { nodes: Array<{ id: string; name: string }> };
        }>;
      };
      issueLabels: { nodes: Array<{ id: string; name: string }> };
    }>(accessToken, query);

    const teams = data.teams.nodes.map((team) => ({ id: team.id, name: team.name }));
    const states = data.teams.nodes.flatMap((team) =>
      team.states.nodes.map((state) => ({
        id: state.id,
        name: state.name,
        teamId: team.id,
        teamName: team.name,
      })),
    );
    const labels = data.issueLabels.nodes.map((label) => ({ id: label.id, name: label.name }));

    return {
      teams,
      states,
      labels,
      priorities: LINEAR_PRIORITIES,
    };
  }

  private extractIssue(payload: unknown): LinearIssue {
    const wrapped = payload as LinearWebhookPayload;
    if (wrapped?.data?.id) {
      return wrapped.data;
    }
    return payload as LinearIssue;
  }

  private async graphql<T>(
    accessToken: string,
    query: string,
    variables?: Record<string, unknown>,
  ): Promise<T> {
    const response = await fetch('https://api.linear.app/graphql', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ query, variables }),
    });

    if (!response.ok) {
      throw new Error(`Linear GraphQL failed: ${await response.text()}`);
    }

    const body = (await response.json()) as {
      data?: T;
      errors?: Array<{ message: string }>;
    };

    if (body.errors?.length) {
      throw new Error(body.errors.map((error) => error.message).join('; '));
    }

    if (!body.data) {
      throw new Error('Linear GraphQL returned no data');
    }

    return body.data;
  }

  private mapPriority(priority?: number): WorkItem['priority'] {
    switch (priority) {
      case 1:
        return 'urgent';
      case 2:
        return 'high';
      case 3:
        return 'medium';
      case 4:
        return 'low';
      default:
        return 'none';
    }
  }
}
