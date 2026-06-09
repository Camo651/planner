const API_BASE = import.meta.env.VITE_API_URL ?? '/api';

export type User = {
  id: string;
  email: string;
  timezone: string;
};

export type LinearIssueFilter = {
  assigneeIsMe: boolean;
  teamNames: string[];
  stateNames: string[];
  labelNames: string[];
  priorities: number[];
};

export type BaseConnectionSettings = {
  readEnabled: boolean;
  writeEnabled: boolean;
};

export type LinearConnectionSettings = BaseConnectionSettings & {
  issueFilter: LinearIssueFilter;
  estimateHours: Record<'0' | '1' | '2' | '3' | '5' | '8', number>;
};

export type MicrosoftTodoConnectionSettings = BaseConnectionSettings & {
  enabledListIds: string[];
};

export type GoogleCalendarConnectionSettings = BaseConnectionSettings & {
  scheduleTimeForTasks: boolean;
};

export type ConnectionSettings =
  | LinearConnectionSettings
  | MicrosoftTodoConnectionSettings
  | GoogleCalendarConnectionSettings;

export type Connection = {
  id: string;
  connector: string;
  status: string;
  metadata: Record<string, unknown>;
  settings: ConnectionSettings;
  createdAt?: string;
  updatedAt?: string;
};

export type LinearFilterOptions = {
  teams: Array<{ id: string; name: string }>;
  states: Array<{ id: string; name: string; teamId: string; teamName: string }>;
  labels: Array<{ id: string; name: string }>;
  priorities: Array<{ value: number; label: string }>;
};

export type ConnectionPreview = {
  total: number;
  items: Array<{
    id: string;
    externalId: string;
    title: string;
    status: string;
    fetchedAt: string;
    summary: Record<string, string | number | null>;
  }>;
};

export type AuditLog = {
  id: string;
  eventType: string;
  payload: unknown;
  createdAt: string;
  correlationId?: string;
};

function authHeaders(): HeadersInit {
  const token = localStorage.getItem('planner_token');
  return token
    ? { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }
    : { 'Content-Type': 'application/json' };
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: { ...authHeaders(), ...init?.headers },
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? `Request failed: ${response.status}`);
  }
  return response.json() as Promise<T>;
}

export const api = {
  me() {
    return request<{ user: User }>('/auth/me');
  },
  connections() {
    return request<Connection[]>('/connections');
  },
  preview(id: string) {
    return request<ConnectionPreview>(`/connections/${id}/preview`);
  },
  audit() {
    return request<AuditLog[]>('/audit');
  },
  pauseConnection(id: string) {
    return request<{ ok: boolean }>(`/connections/${id}/pause`, { method: 'POST' });
  },
  resumeConnection(id: string) {
    return request<{ ok: boolean }>(`/connections/${id}/resume`, { method: 'POST' });
  },
  disconnectConnection(id: string) {
    return request<{ ok: boolean }>(`/connections/${id}/disconnect`, { method: 'POST' });
  },
  updateSettings(id: string, settings: Partial<ConnectionSettings>) {
    return request<{ ok: boolean; settings: ConnectionSettings }>(`/connections/${id}/settings`, {
      method: 'PATCH',
      body: JSON.stringify(settings),
    });
  },
  lists(id: string) {
    return request<{ lists: Array<{ id: string; displayName: string }> }>(`/connections/${id}/lists`);
  },
  linearFilters(id: string) {
    return request<LinearFilterOptions>(`/connections/${id}/linear-filters`);
  },
  connectUrl(connector: string) {
    const token = localStorage.getItem('planner_token');
    return `/api/oauth/${connector}/start${token ? `?token=${encodeURIComponent(token)}` : ''}`;
  },
};
