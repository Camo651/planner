import { ConnectorRegistry, type TokenSet, decryptTokens, encryptTokens, getConfig } from '@planner/common';
import { GoogleCalendarConnector } from './google-calendar/index.js';
import { LinearConnector } from './linear/index.js';
import { MicrosoftTodoConnector } from './microsoft-todo/index.js';

export type StoredTokenSet = TokenSet & {
  connector?: string;
};

export function createConnectorRegistry(): ConnectorRegistry {
  const registry = new ConnectorRegistry();
  registry.register(new LinearConnector());
  registry.register(new MicrosoftTodoConnector());
  registry.register(new GoogleCalendarConnector());
  return registry;
}

export { LinearConnector, type LinearFilterOptions } from './linear/index.js';
export { MicrosoftTodoConnector } from './microsoft-todo/index.js';
export { GoogleCalendarConnector } from './google-calendar/index.js';
export { registerGoogleCalendarWatchIfPossible, googleCalendarWebhookUrl } from './google-calendar/watch.js';

export function parseStoredTokens(encryptedTokens: string | null | undefined): StoredTokenSet {
  if (!encryptedTokens) {
    throw new Error('Connection has no tokens');
  }
  return JSON.parse(decryptTokens(encryptedTokens)) as StoredTokenSet;
}

export async function getAccessToken(
  encryptedTokens: string | null | undefined,
  connectionRepo?: {
    findById: (
      id: string,
    ) => Promise<
      | {
          id: string;
          connector: string;
          encryptedTokens: string | null;
          metadata: unknown;
        }
      | undefined
    >;
    upsertTokens: (id: string, encrypted: string, metadata?: Record<string, unknown>) => Promise<void>;
  },
  connectionId?: string,
): Promise<string> {
  const stored = parseStoredTokens(encryptedTokens);
  const expiresAt = stored.expiresAt ? new Date(stored.expiresAt) : null;

  if (
    expiresAt &&
    expiresAt.getTime() <= Date.now() + 60_000 &&
    stored.refreshToken &&
    connectionRepo &&
    connectionId
  ) {
    const connection = await connectionRepo.findById(connectionId);
    const refreshed = await refreshAccessToken({
      ...stored,
      connector: stored.connector ?? connection?.connector,
    });
    await storeTokenSet(connectionRepo, connectionId, refreshed);
    return refreshed.accessToken;
  }

  return stored.accessToken;
}

export async function refreshAccessToken(stored: StoredTokenSet): Promise<TokenSet> {
  if (!stored.refreshToken) {
    throw new Error('No refresh token available');
  }

  const connector = stored.connector ?? 'microsoft-todo';

  if (connector === 'microsoft-todo') {
    const config = getConfig();
    const response = await fetch(
      `https://login.microsoftonline.com/${config.MICROSOFT_TENANT}/oauth2/v2.0/token`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: config.MICROSOFT_CLIENT_ID ?? '',
          client_secret: config.MICROSOFT_CLIENT_SECRET ?? '',
          grant_type: 'refresh_token',
          refresh_token: stored.refreshToken,
        }),
      },
    );
    if (!response.ok) {
      throw new Error(`Microsoft token refresh failed: ${await response.text()}`);
    }
    const data = (await response.json()) as {
      access_token: string;
      refresh_token?: string;
      expires_in?: number;
      scope?: string;
    };
    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token ?? stored.refreshToken,
      expiresAt: data.expires_in ? new Date(Date.now() + data.expires_in * 1000) : undefined,
      scope: data.scope,
      connector,
    } as StoredTokenSet;
  }

  if (connector === 'google-calendar') {
    const config = getConfig();
    const response = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: config.GOOGLE_CLIENT_ID ?? '',
        client_secret: config.GOOGLE_CLIENT_SECRET ?? '',
        grant_type: 'refresh_token',
        refresh_token: stored.refreshToken,
      }),
    });
    if (!response.ok) {
      throw new Error(`Google token refresh failed: ${await response.text()}`);
    }
    const data = (await response.json()) as {
      access_token: string;
      expires_in?: number;
      scope?: string;
    };
    return {
      accessToken: data.access_token,
      refreshToken: stored.refreshToken,
      expiresAt: data.expires_in ? new Date(Date.now() + data.expires_in * 1000) : undefined,
      scope: data.scope,
      connector,
    } as StoredTokenSet;
  }

  throw new Error(`Refresh not supported for connector: ${connector}`);
}

export async function storeTokenSet(
  connectionRepo: {
    upsertTokens: (id: string, encrypted: string, metadata?: Record<string, unknown>) => Promise<void>;
  },
  connectionId: string,
  tokenSet: TokenSet,
  metadata?: Record<string, unknown>,
): Promise<void> {
  const encrypted = encryptTokens(JSON.stringify(tokenSet));
  await connectionRepo.upsertTokens(connectionId, encrypted, metadata);
}

export async function storeTokenSetForConnector(
  connectionRepo: {
    upsertTokens: (id: string, encrypted: string, metadata?: Record<string, unknown>) => Promise<void>;
  },
  connectionId: string,
  connector: string,
  tokenSet: TokenSet,
  metadata?: Record<string, unknown>,
): Promise<void> {
  const encrypted = encryptTokens(JSON.stringify({ ...tokenSet, connector }));
  await connectionRepo.upsertTokens(connectionId, encrypted, metadata);
}

export async function updateConnectionMetadata(
  connectionRepo: {
    upsertTokens: (id: string, encrypted: string, metadata?: Record<string, unknown>) => Promise<void>;
    findById: (id: string) => Promise<{ encryptedTokens: string | null; metadata: unknown } | undefined>;
  },
  connectionId: string,
  metadata: Record<string, unknown>,
): Promise<void> {
  const connection = await connectionRepo.findById(connectionId);
  if (!connection?.encryptedTokens) {
    throw new Error('Connection not found');
  }
  await connectionRepo.upsertTokens(connectionId, connection.encryptedTokens, {
    ...(connection.metadata as Record<string, unknown>),
    ...metadata,
  });
}
