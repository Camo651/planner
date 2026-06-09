import {
  type Action,
  type Capability,
  type Connector,
  type ExecuteResult,
  type NormalizedEvent,
  type PollResult,
  type RemoteRecord,
  type RemoteWrite,
  type TokenSet,
  type WebhookRequest,
  type WorkItem,
  getConfig,
} from '@planner/common';

type GraphTask = {
  id: string;
  title: string;
  body?: { content?: string };
  status?: string;
  importance?: string;
  dueDateTime?: { dateTime: string; timeZone: string };
  lastModifiedDateTime?: string;
  parentReference?: { id: string; displayName?: string };
};

type GraphTaskList = {
  id: string;
  displayName: string;
};

export class MicrosoftTodoConnector implements Connector {
  readonly id = 'microsoft-todo';
  readonly capabilities: Capability[] = ['read_tasks', 'write_tasks', 'polling'];

  getAuthUrl(state: string): string {
    const config = getConfig();
    const tenant = config.MICROSOFT_TENANT;
    const params = new URLSearchParams({
      client_id: config.MICROSOFT_CLIENT_ID ?? '',
      response_type: 'code',
      redirect_uri: `${config.PUBLIC_WEBHOOK_BASE_URL}/oauth/microsoft-todo/callback`,
      response_mode: 'query',
      scope: 'offline_access Tasks.ReadWrite User.Read',
      state,
    });
    return `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/authorize?${params.toString()}`;
  }

  async handleCallback(code: string): Promise<TokenSet> {
    if (!code) {
      throw new Error('Microsoft OAuth callback missing authorization code');
    }

    const config = getConfig();
    const tenant = config.MICROSOFT_TENANT;
    const response = await fetch(
      `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: config.MICROSOFT_CLIENT_ID ?? '',
          client_secret: config.MICROSOFT_CLIENT_SECRET ?? '',
          grant_type: 'authorization_code',
          code,
          redirect_uri: `${config.PUBLIC_WEBHOOK_BASE_URL}/oauth/microsoft-todo/callback`,
        }),
      },
    );

    if (!response.ok) {
      throw new Error(`Microsoft OAuth failed: ${await response.text()}`);
    }

    const data = (await response.json()) as {
      access_token: string;
      refresh_token?: string;
      expires_in?: number;
      scope?: string;
    };

    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      expiresAt: data.expires_in ? new Date(Date.now() + data.expires_in * 1000) : undefined,
      scope: data.scope,
    };
  }

  verifyWebhook(_request: WebhookRequest): boolean {
    return false;
  }

  parseWebhook(_request: WebhookRequest, _connectionId: string, _userId: string): NormalizedEvent[] {
    return [];
  }

  async poll(accessToken: string, cursor?: string, listIds?: string[]): Promise<PollResult> {
    const allLists = await this.fetchLists(accessToken);
    const lists =
      listIds && listIds.length > 0
        ? allLists.filter((list) => listIds.includes(list.id))
        : allLists;
    const events: PollResult['events'] = [];
    let cursors: Record<string, string> = {};
    if (cursor) {
      try {
        cursors = JSON.parse(cursor) as Record<string, string>;
      } catch {
        cursors = {};
      }
    }
    const nextCursors: Record<string, string> = { ...cursors };

    for (const list of lists) {
      let url =
        cursors[list.id] ??
        `https://graph.microsoft.com/v1.0/me/todo/lists/${list.id}/tasks/delta`;

      while (url) {
        const response = await fetch(url, {
          headers: { Authorization: `Bearer ${accessToken}` },
        });

        if (!response.ok) {
          break;
        }

        const data = (await response.json()) as {
          value?: GraphTask[];
          '@odata.nextLink'?: string;
          '@odata.deltaLink'?: string;
        };

        for (const task of data.value ?? []) {
          events.push({
            externalId: task.id,
            eventType: task.status === 'completed' ? 'updated' : 'created',
            payload: { task, list },
            occurredAt: task.lastModifiedDateTime
              ? new Date(task.lastModifiedDateTime)
              : new Date(),
          });
        }

        if (data['@odata.deltaLink']) {
          nextCursors[list.id] = data['@odata.deltaLink'];
          break;
        }

        url = data['@odata.nextLink'] ?? '';
      }
    }

    return { events, cursor: JSON.stringify(nextCursors) };
  }

  toCanonical(record: RemoteRecord, userId: string): WorkItem {
    const payload = record.payload as { task: GraphTask; list: GraphTaskList };
    const { task, list } = payload;
    const listName = list.displayName.toLowerCase();
    const isPersonal =
      listName.includes('personal') ||
      listName.includes('home') ||
      listName.includes('groceries');

    return {
      userId,
      kind: 'task',
      title: task.title,
      description: task.body?.content ?? null,
      status: task.status === 'completed' ? 'done' : 'open',
      priority: task.importance === 'high' ? 'high' : 'none',
      dueAt: task.dueDateTime?.dateTime ?? null,
      domain: isPersonal ? 'personal' : 'work',
      labels: [list.displayName],
      assignee: null,
      projectRef: list.id,
      provenance: {
        originConnector: this.id,
        originExternalId: task.id,
        lastModifiedBy: 'user',
        syncGeneration: 0,
      },
      metadata: { listId: list.id, listName: list.displayName },
    };
  }

  fromCanonical(item: WorkItem, actionType: 'create' | 'update' | 'delete', params: Record<string, unknown>): RemoteWrite {
    const listId = String(params.listId ?? item.metadata.listId ?? '');
    const taskId = String(params.taskId ?? item.provenance.originExternalId);

    if (actionType === 'delete') {
      return {
        method: 'DELETE',
        path: `/v1.0/me/todo/lists/${listId}/tasks/${taskId}`,
      };
    }

    if (actionType === 'create') {
      return {
        method: 'POST',
        path: `/v1.0/me/todo/lists/${listId}/tasks`,
        body: {
          title: params.title ?? item.title,
          body: { content: item.description ?? '', contentType: 'text' },
          dueDateTime: params.dueDateTime
            ? { dateTime: params.dueDateTime, timeZone: 'UTC' }
            : undefined,
        },
      };
    }

    return {
      method: 'PATCH',
      path: `/v1.0/me/todo/lists/${listId}/tasks/${taskId}`,
      body: {
        title: params.title ?? item.title,
        status: params.status,
      },
    };
  }

  async execute(accessToken: string, action: Action): Promise<ExecuteResult> {
    const write = this.fromCanonical(
      {
        userId: '',
        kind: 'task',
        title: String(action.params.title ?? 'Synced task'),
        status: 'open',
        priority: 'none',
        domain: action.params.listKind === 'personal' ? 'personal' : 'work',
        labels: [],
        provenance: {
          originConnector: this.id,
          originExternalId: String(action.params.taskId ?? ''),
          lastModifiedBy: 'system',
          syncGeneration: 1,
        },
        metadata: { listId: action.params.listId },
      },
      action.type === 'delete' ? 'delete' : action.type === 'update' ? 'update' : 'create',
      action.params,
    );

    const response = await fetch(`https://graph.microsoft.com${write.path}`, {
      method: write.method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: write.body ? JSON.stringify(write.body) : undefined,
    });

    if (!response.ok) {
      throw new Error(`Microsoft To Do execute failed: ${await response.text()}`);
    }

    const data = action.type === 'delete' ? null : ((await response.json()) as GraphTask);
    return {
      externalId: data?.id ?? String(action.params.taskId ?? action.idempotencyKey),
      raw: data,
    };
  }

  async fetchLists(accessToken: string): Promise<GraphTaskList[]> {
    const response = await fetch('https://graph.microsoft.com/v1.0/me/todo/lists', {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!response.ok) {
      throw new Error(`Failed to fetch To Do lists: ${await response.text()}`);
    }
    const data = (await response.json()) as { value: GraphTaskList[] };
    return data.value;
  }

  resolveListId(
    lists: GraphTaskList[],
    mapping: { workListId?: string; personalListId?: string },
    kind: 'work' | 'personal',
  ): string | undefined {
    if (kind === 'work' && mapping.workListId) {
      return mapping.workListId;
    }
    if (kind === 'personal' && mapping.personalListId) {
      return mapping.personalListId;
    }

    const matcher = kind === 'work' ? /work|job|office/i : /personal|home|private/i;
    return lists.find((list) => matcher.test(list.displayName))?.id;
  }
}
