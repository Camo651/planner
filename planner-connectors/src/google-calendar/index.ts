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

type CalendarEvent = {
  id: string;
  summary?: string;
  description?: string;
  start?: { dateTime?: string; date?: string; timeZone?: string };
  end?: { dateTime?: string; date?: string; timeZone?: string };
  status?: string;
  iCalUID?: string;
};

type CalendarWebhookPayload = {
  channelId?: string;
  resourceId?: string;
  resourceState?: string;
  resourceUri?: string;
};

export class GoogleCalendarConnector implements Connector {
  readonly id = 'google-calendar';
  readonly capabilities: Capability[] = [
    'read_calendar',
    'write_calendar',
    'webhooks',
  ];

  getAuthUrl(state: string): string {
    const config = getConfig();
    const params = new URLSearchParams({
      client_id: config.GOOGLE_CLIENT_ID ?? '',
      redirect_uri: `${config.PUBLIC_WEBHOOK_BASE_URL}/oauth/google-calendar/callback`,
      response_type: 'code',
      scope: 'https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.readonly',
      access_type: 'offline',
      prompt: 'consent',
      state,
    });
    return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
  }

  async handleCallback(code: string): Promise<TokenSet> {
    const config = getConfig();
    const response = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: config.GOOGLE_CLIENT_ID ?? '',
        client_secret: config.GOOGLE_CLIENT_SECRET ?? '',
        grant_type: 'authorization_code',
        code,
        redirect_uri: `${config.PUBLIC_WEBHOOK_BASE_URL}/oauth/google-calendar/callback`,
      }),
    });

    if (!response.ok) {
      throw new Error(`Google OAuth failed: ${await response.text()}`);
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

  verifyWebhook(request: WebhookRequest, expectedToken?: string): boolean {
    const token = request.headers['x-goog-channel-token'];
    if (typeof token !== 'string' || token.length === 0) {
      return false;
    }
    if (expectedToken) {
      return token === expectedToken;
    }
    return true;
  }

  async fetchChangedEvents(
    accessToken: string,
    calendarId = 'primary',
    updatedMin?: string,
  ): Promise<CalendarEvent[]> {
    const params = new URLSearchParams({
      singleEvents: 'true',
      orderBy: 'updated',
      maxResults: '25',
    });
    if (updatedMin) {
      params.set('updatedMin', updatedMin);
    }

    const response = await fetch(
      `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events?${params.toString()}`,
      { headers: { Authorization: `Bearer ${accessToken}` } },
    );

    if (!response.ok) {
      throw new Error(`Failed to fetch calendar events: ${await response.text()}`);
    }

    const data = (await response.json()) as { items?: CalendarEvent[] };
    return data.items ?? [];
  }

  parseWebhook(request: WebhookRequest, connectionId: string, userId: string): NormalizedEvent[] {
    const resourceState = request.headers['x-goog-resource-state'];
    if (resourceState === 'sync') {
      return [];
    }

    const resourceId = request.headers['x-goog-resource-id'];
    if (!resourceId || Array.isArray(resourceId)) {
      return [];
    }

    return [
      {
        connectionId,
        connector: this.id,
        externalId: resourceId,
        eventType: 'updated',
        occurredAt: new Date(),
        payload: request.body as CalendarWebhookPayload,
        userId,
      },
    ];
  }

  toCanonical(record: RemoteRecord, userId: string): WorkItem {
    const event = record.payload as CalendarEvent;
    const start = event.start?.dateTime ?? event.start?.date;
    const end = event.end?.dateTime ?? event.end?.date;

    return {
      userId,
      kind: 'calendar_block',
      title: event.summary ?? 'Calendar event',
      description: event.description ?? null,
      status: event.status === 'cancelled' ? 'cancelled' : 'open',
      priority: 'none',
      scheduledStart: start ? new Date(start).toISOString() : null,
      scheduledEnd: end ? new Date(end).toISOString() : null,
      domain: 'unknown',
      labels: ['calendar'],
      assignee: null,
      projectRef: null,
      provenance: {
        originConnector: this.id,
        originExternalId: event.id,
        lastModifiedBy: 'user',
        syncGeneration: 0,
      },
      metadata: { iCalUID: event.iCalUID },
    };
  }

  fromCanonical(item: WorkItem, actionType: 'create' | 'update' | 'delete', params: Record<string, unknown>): RemoteWrite {
    const calendarId = encodeURIComponent(String(params.calendarId ?? 'primary'));
    const eventId = String(params.eventId ?? item.provenance.originExternalId);

    if (actionType === 'delete') {
      return {
        method: 'DELETE',
        path: `/calendar/v3/calendars/${calendarId}/events/${eventId}`,
      };
    }

    const body = {
      summary: params.title ?? item.title,
      description: params.description ?? item.description ?? undefined,
      start: {
        dateTime: params.start ?? item.scheduledStart,
        timeZone: 'UTC',
      },
      end: {
        dateTime: params.end ?? item.scheduledEnd,
        timeZone: 'UTC',
      },
    };

    if (actionType === 'update') {
      return {
        method: 'PATCH',
        path: `/calendar/v3/calendars/${calendarId}/events/${eventId}`,
        body,
      };
    }

    return {
      method: 'POST',
      path: `/calendar/v3/calendars/${calendarId}/events`,
      body,
    };
  }

  async execute(accessToken: string, action: Action): Promise<ExecuteResult> {
    const write = this.fromCanonical(
      {
        userId: '',
        kind: 'calendar_block',
        title: String(action.params.title ?? 'Focus block'),
        status: 'open',
        priority: 'none',
        domain: 'work',
        labels: [],
        scheduledStart: action.params.start ? String(action.params.start) : null,
        scheduledEnd: action.params.end ? String(action.params.end) : null,
        provenance: {
          originConnector: this.id,
          originExternalId: String(action.params.eventId ?? ''),
          lastModifiedBy: 'system',
          syncGeneration: 1,
        },
        metadata: {},
      },
      action.type === 'delete' ? 'delete' : action.type === 'update' ? 'update' : 'create',
      action.params,
    );

    const response = await fetch(`https://www.googleapis.com${write.path}`, {
      method: write.method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: write.body ? JSON.stringify(write.body) : undefined,
    });

    if (!response.ok) {
      throw new Error(`Google Calendar execute failed: ${await response.text()}`);
    }

    const data = action.type === 'delete' ? null : ((await response.json()) as CalendarEvent);
    return {
      externalId: data?.id ?? String(action.params.eventId ?? action.idempotencyKey),
      etag: data?.iCalUID ?? null,
      raw: data,
    };
  }

  async getFreeBusy(
    accessToken: string,
    timeMin: string,
    timeMax: string,
  ): Promise<Array<{ start: string; end: string }>> {
    const response = await fetch('https://www.googleapis.com/calendar/v3/freeBusy', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        timeMin,
        timeMax,
        items: [{ id: 'primary' }],
      }),
    });

    if (!response.ok) {
      return [];
    }

    const data = (await response.json()) as {
      calendars?: Record<string, { busy?: Array<{ start: string; end: string }> }>;
    };

    return data.calendars?.primary?.busy ?? [];
  }

  async registerWatch(
    accessToken: string,
    calendarId: string,
    channelId: string,
    webhookUrl: string,
    channelToken: string,
  ): Promise<{ resourceId: string; expiration: string }> {
    const response = await fetch(
      `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events/watch`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          id: channelId,
          type: 'web_hook',
          address: webhookUrl,
          token: channelToken,
        }),
      },
    );

    if (!response.ok) {
      throw new Error(`Google watch registration failed: ${await response.text()}`);
    }

    const data = (await response.json()) as { resourceId: string; expiration: string };
    return data;
  }
}
