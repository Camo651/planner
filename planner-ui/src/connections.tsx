import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  api,
  type Connection,
  type ConnectionPreview,
  type ConnectionSettings,
  type GoogleCalendarConnectionSettings,
  type LinearConnectionSettings,
  type LinearFilterOptions,
  type MicrosoftTodoConnectionSettings,
} from './api';
import { useAuth } from './auth';

const CONNECTORS = [
  { id: 'linear', name: 'Linear', description: 'Work issues and assignments' },
  { id: 'microsoft-todo', name: 'Microsoft To Do', description: 'Personal and work task lists' },
  { id: 'google-calendar', name: 'Google Calendar', description: 'Schedule focus blocks' },
] as const;

const LINEAR_ESTIMATE_POINTS = ['0', '1', '2', '3', '5', '8'] as const;

function isConnected(connection: Connection): boolean {
  return connection.status === 'active';
}

function MultiSelect({
  label,
  hint,
  options,
  selected,
  disabled,
  onChange,
}: {
  label: string;
  hint?: string;
  options: Array<{ value: string; label: string }>;
  selected: string[];
  disabled?: boolean;
  onChange: (values: string[]) => void;
}) {
  const size = Math.min(8, Math.max(4, options.length || 4));

  return (
    <label>
      {label}
      <select
        multiple
        size={size}
        className="multi-select"
        value={selected}
        disabled={disabled || options.length === 0}
        onChange={(event) => {
          onChange(Array.from(event.target.selectedOptions, (option) => option.value));
        }}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      {hint ? <span className="muted small block">{hint}</span> : null}
    </label>
  );
}

export function ConnectionsPage() {
  const { user } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const [connections, setConnections] = useState<Connection[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(searchParams.get('error') ?? '');

  async function load() {
    setLoading(true);
    try {
      const rows = await api.connections();
      setConnections(rows);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load connections');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  useEffect(() => {
    const oauthError = searchParams.get('error');
    const connected = searchParams.get('connected');
    if (oauthError) {
      setError(oauthError);
    } else if (connected) {
      setError('');
    }
    if (oauthError || connected) {
      setSearchParams({}, { replace: true });
    }
  }, [searchParams, setSearchParams]);

  function connect(connector: string) {
    window.location.href = api.connectUrl(connector);
  }

  return (
    <div className="page connections-page">
      <header className="header">
        <div>
          <h1>Connections</h1>
          <p className="muted">{user?.email}</p>
        </div>
        <nav>
          <Link to="/dashboard">Dashboard</Link>
          <Link to="/audit">Audit log</Link>
        </nav>
      </header>

      {error ? <p className="error">{error}</p> : null}
      {loading ? <p>Loading...</p> : null}

      <div className="connection-stack">
        {CONNECTORS.map((connector) => {
          const connection = connections.find((row) => row.connector === connector.id);
          const connected = connection ? isConnected(connection) : false;

          return (
            <ConnectionPanel
              key={connector.id}
              connector={connector}
              connection={connection}
              connected={connected}
              onConnect={() => connect(connector.id)}
              onReload={load}
            />
          );
        })}
      </div>
    </div>
  );
}

function ConnectionPanel({
  connector,
  connection,
  connected,
  onConnect,
  onReload,
}: {
  connector: (typeof CONNECTORS)[number];
  connection?: Connection;
  connected: boolean;
  onConnect: () => void;
  onReload: () => Promise<void>;
}) {
  const [preview, setPreview] = useState<ConnectionPreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [lists, setLists] = useState<Array<{ id: string; displayName: string }>>([]);
  const [linearFilters, setLinearFilters] = useState<LinearFilterOptions | null>(null);
  const [linearFiltersLoading, setLinearFiltersLoading] = useState(false);
  const [linearFiltersError, setLinearFiltersError] = useState('');
  const [saving, setSaving] = useState(false);
  const [settings, setSettings] = useState<ConnectionSettings | null>(
    connection?.settings ?? null,
  );

  useEffect(() => {
    setSettings(connection?.settings ?? null);
  }, [connection?.settings, connection?.id]);

  useEffect(() => {
    if (!connected || !connection) {
      setPreview(null);
      return;
    }

    setPreviewLoading(true);
    api
      .preview(connection.id)
      .then(setPreview)
      .catch(() => setPreview(null))
      .finally(() => setPreviewLoading(false));

    if (connection.connector === 'microsoft-todo') {
      api
        .lists(connection.id)
        .then(({ lists: fetchedLists }) => setLists(fetchedLists))
        .catch(() => {
          const cached = connection.metadata.availableLists as Array<{ id: string; displayName: string }> | undefined;
          setLists(cached ?? []);
        });
    }

    if (connection.connector === 'linear') {
      setLinearFiltersLoading(true);
      setLinearFiltersError('');
      api
        .linearFilters(connection.id)
        .then(setLinearFilters)
        .catch((err) => {
          const cached = connection.metadata.availableLinearFilters as LinearFilterOptions | undefined;
          setLinearFilters(cached ?? null);
          setLinearFiltersError(err instanceof Error ? err.message : 'Failed to load Linear filters');
        })
        .finally(() => setLinearFiltersLoading(false));
    }
  }, [connected, connection?.id, connection?.connector, connection?.metadata]);

  async function saveSettings(patch: Partial<ConnectionSettings>) {
    if (!connection) {
      return;
    }
    setSaving(true);
    try {
      const { settings: saved } = await api.updateSettings(connection.id, patch);
      setSettings(saved);
      await onReload();
    } finally {
      setSaving(false);
    }
  }

  async function logout() {
    if (!connection) {
      return;
    }
    await api.disconnectConnection(connection.id);
    await onReload();
  }

  return (
    <section className="card connection-panel">
      <div className="connection-panel-header">
        <div>
          <h2>{connector.name}</h2>
          <p className="muted">{connector.description}</p>
        </div>
        <div className="actions">
          {connected && connection ? (
            <>
              <span className="status-pill active">Connected</span>
              {connection.status === 'active' ? (
                <button type="button" onClick={() => api.pauseConnection(connection.id).then(onReload)}>
                  Pause sync
                </button>
              ) : (
                <button type="button" onClick={() => api.resumeConnection(connection.id).then(onReload)}>
                  Resume sync
                </button>
              )}
              <button type="button" onClick={onConnect}>
                Reconnect
              </button>
            </>
          ) : (
            <>
              <span className="status-pill">Not connected</span>
              <button type="button" onClick={onConnect}>
                Connect
              </button>
            </>
          )}
        </div>
      </div>

      {connected && connection && settings ? (
        <div className="connection-panel-body">
          <div className="connection-section">
            <h3>Synced data</h3>
            {previewLoading ? <p className="muted">Loading synced items...</p> : null}
            {!previewLoading && preview && preview.items.length > 0 ? (
              <>
                <p className="muted small">{preview.total} item(s) tracked from {connector.name}</p>
                <ul className="preview-list">
                  {preview.items.map((item) => (
                    <li key={item.id}>
                      <div className="preview-title">{item.title}</div>
                      <div className="preview-meta">
                        {Object.entries(item.summary)
                          .filter(([, value]) => value !== null && value !== '')
                          .map(([key, value]) => (
                            <span key={key}>
                              {key}: {String(value)}
                            </span>
                          ))}
                      </div>
                      <div className="preview-time">
                        Last seen {new Date(item.fetchedAt).toLocaleString()}
                      </div>
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
            {!previewLoading && (!preview || preview.items.length === 0) ? (
              <p className="muted">No data synced yet. Changes in {connector.name} will appear here.</p>
            ) : null}
          </div>

          <div className="connection-section">
            <h3>Settings</h3>
            <CommonSettings
              settings={settings}
              saving={saving}
              onSave={saveSettings}
              onLogout={logout}
            />

            {connection.connector === 'linear' ? (
              <LinearSettings
                settings={settings as LinearConnectionSettings}
                filterOptions={linearFilters}
                loading={linearFiltersLoading}
                error={linearFiltersError}
                saving={saving}
                onRefresh={
                  connection
                    ? () => {
                        setLinearFiltersLoading(true);
                        setLinearFiltersError('');
                        return api
                          .linearFilters(connection.id)
                          .then(setLinearFilters)
                          .catch((err) => {
                            setLinearFiltersError(
                              err instanceof Error ? err.message : 'Failed to load Linear filters',
                            );
                          })
                          .finally(() => setLinearFiltersLoading(false));
                      }
                    : undefined
                }
                onSave={saveSettings}
              />
            ) : null}

            {connection.connector === 'microsoft-todo' ? (
              <MicrosoftTodoSettings
                settings={settings as MicrosoftTodoConnectionSettings}
                lists={lists}
                saving={saving}
                onSave={saveSettings}
              />
            ) : null}

            {connection.connector === 'google-calendar' ? (
              <GoogleCalendarSettings
                settings={settings as GoogleCalendarConnectionSettings}
                metadata={connection.metadata}
                saving={saving}
                onSave={saveSettings}
              />
            ) : null}
          </div>
        </div>
      ) : null}
    </section>
  );
}

function CommonSettings({
  settings,
  saving,
  onSave,
  onLogout,
}: {
  settings: ConnectionSettings;
  saving: boolean;
  onSave: (patch: Partial<ConnectionSettings>) => Promise<void>;
  onLogout: () => Promise<void>;
}) {
  return (
    <div className="settings-group">
      <label className="toggle-row">
        <input
          type="checkbox"
          checked={settings.readEnabled}
          onChange={(event) => void onSave({ readEnabled: event.target.checked })}
          disabled={saving}
        />
        <span>
          <strong>Read data</strong>
          <span className="muted block">Use this integration as an input source</span>
        </span>
      </label>

      <label className="toggle-row">
        <input
          type="checkbox"
          checked={settings.writeEnabled}
          onChange={(event) => void onSave({ writeEnabled: event.target.checked })}
          disabled={saving}
        />
        <span>
          <strong>Write data</strong>
          <span className="muted block">Allow Planner to create or update items here</span>
        </span>
      </label>

      <button type="button" className="danger" onClick={() => void onLogout()} disabled={saving}>
        Logout
      </button>
    </div>
  );
}

function LinearSettings({
  settings,
  filterOptions,
  loading,
  error,
  saving,
  onRefresh,
  onSave,
}: {
  settings: LinearConnectionSettings;
  filterOptions: LinearFilterOptions | null;
  loading: boolean;
  error: string;
  saving: boolean;
  onRefresh?: () => Promise<void>;
  onSave: (patch: Partial<LinearConnectionSettings>) => Promise<void>;
}) {
  const teamOptions =
    filterOptions?.teams.map((team) => ({ value: team.name, label: team.name })) ?? [];
  const stateOptions = [...new Map(
    (filterOptions?.states ?? []).map((state) => [
      state.name,
      { value: state.name, label: `${state.teamName} · ${state.name}` },
    ]),
  ).values()];
  const labelOptions =
    filterOptions?.labels.map((label) => ({ value: label.name, label: label.name })) ?? [];
  const priorityOptions =
    filterOptions?.priorities.map((priority) => ({
      value: String(priority.value),
      label: priority.label,
    })) ?? [];

  return (
    <div className="settings-group">
      <div className="settings-group-header">
        <h4>Linear filters</h4>
        {onRefresh ? (
          <button type="button" onClick={() => void onRefresh()} disabled={loading || saving}>
            Refresh from Linear
          </button>
        ) : null}
      </div>
      <p className="muted small">Only issues matching these filters are ingested as input.</p>
      {loading ? <p className="muted small">Loading teams, states, labels, and priorities...</p> : null}
      {error ? <p className="error small">{error}</p> : null}

      <label className="toggle-row">
        <input
          type="checkbox"
          checked={settings.issueFilter.assigneeIsMe}
          onChange={(event) =>
            void onSave({
              issueFilter: { ...settings.issueFilter, assigneeIsMe: event.target.checked },
            })
          }
          disabled={saving}
        />
        <span>Only issues assigned to me</span>
      </label>

      <MultiSelect
        label="Teams"
        hint="Hold Cmd/Ctrl to select multiple. Leave empty to include all teams."
        options={teamOptions}
        selected={settings.issueFilter.teamNames}
        disabled={saving || loading}
        onChange={(teamNames) => void onSave({ issueFilter: { ...settings.issueFilter, teamNames } })}
      />

      <MultiSelect
        label="States"
        hint="Hold Cmd/Ctrl to select multiple. Leave empty to include all states."
        options={stateOptions}
        selected={settings.issueFilter.stateNames}
        disabled={saving || loading}
        onChange={(stateNames) => void onSave({ issueFilter: { ...settings.issueFilter, stateNames } })}
      />

      <MultiSelect
        label="Labels"
        hint="Hold Cmd/Ctrl to select multiple. Leave empty to include all labels."
        options={labelOptions}
        selected={settings.issueFilter.labelNames}
        disabled={saving || loading}
        onChange={(labelNames) => void onSave({ issueFilter: { ...settings.issueFilter, labelNames } })}
      />

      <MultiSelect
        label="Priorities"
        hint="Hold Cmd/Ctrl to select multiple. Leave empty to include all priorities."
        options={priorityOptions}
        selected={settings.issueFilter.priorities.map(String)}
        disabled={saving || loading}
        onChange={(values) =>
          void onSave({
            issueFilter: {
              ...settings.issueFilter,
              priorities: values.map(Number),
            },
          })
        }
      />

      <h4>Estimate to hours</h4>
      <p className="muted small">Map Linear story point estimates to calendar block duration.</p>
      <div className="estimate-grid">
        {LINEAR_ESTIMATE_POINTS.map((point) => (
          <EstimateHoursInput
            key={point}
            point={point}
            value={settings.estimateHours[point]}
            saving={saving}
            onSave={(hours) =>
              onSave({
                estimateHours: {
                  ...settings.estimateHours,
                  [point]: hours,
                },
              })
            }
          />
        ))}
      </div>
    </div>
  );
}

function EstimateHoursInput({
  point,
  value,
  saving,
  onSave,
}: {
  point: string;
  value: number;
  saving: boolean;
  onSave: (hours: number) => Promise<void>;
}) {
  const [draft, setDraft] = useState(String(value));

  useEffect(() => {
    setDraft(String(value));
  }, [value]);

  return (
    <label>
      {point} pts
      <input
        type="number"
        min={0}
        step={0.25}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => void onSave(Number(draft))}
        disabled={saving}
      />
      hrs
    </label>
  );
}

function MicrosoftTodoSettings({
  settings,
  lists,
  saving,
  onSave,
}: {
  settings: MicrosoftTodoConnectionSettings;
  lists: Array<{ id: string; displayName: string }>;
  saving: boolean;
  onSave: (patch: Partial<MicrosoftTodoConnectionSettings>) => Promise<void>;
}) {
  function toggleList(listId: string, checked: boolean) {
    const allIds = lists.map((list) => list.id);
    let enabledListIds =
      settings.enabledListIds.length === 0 ? [...allIds] : [...settings.enabledListIds];

    if (checked) {
      if (!enabledListIds.includes(listId)) {
        enabledListIds.push(listId);
      }
    } else {
      enabledListIds = enabledListIds.filter((id) => id !== listId);
    }

    if (enabledListIds.length === allIds.length) {
      enabledListIds = [];
    }

    void onSave({ enabledListIds });
  }

  const isListEnabled = (listId: string) =>
    settings.enabledListIds.length === 0 || settings.enabledListIds.includes(listId);

  return (
    <div className="settings-group">
      <h4>Lists to consider</h4>
      <p className="muted small">Only tasks from selected lists are used as input. Leave all unchecked to include every list.</p>
      {lists.length === 0 ? <p className="muted">No lists loaded yet.</p> : null}
      <div className="checkbox-grid">
        {lists.map((list) => (
          <label key={list.id} className="inline-check">
            <input
              type="checkbox"
              checked={isListEnabled(list.id)}
              onChange={(event) => toggleList(list.id, event.target.checked)}
              disabled={saving}
            />
            {list.displayName}
          </label>
        ))}
      </div>
    </div>
  );
}

function GoogleCalendarSettings({
  settings,
  metadata,
  saving,
  onSave,
}: {
  settings: GoogleCalendarConnectionSettings;
  metadata: Record<string, unknown>;
  saving: boolean;
  onSave: (patch: Partial<GoogleCalendarConnectionSettings>) => Promise<void>;
}) {
  const syncMode = String(metadata.syncMode ?? 'unknown');
  const watchWarning = metadata.gcalWatchWarning ? String(metadata.gcalWatchWarning) : null;

  return (
    <div className="settings-group">
      <h4>Calendar behavior</h4>
      <label className="toggle-row">
        <input
          type="checkbox"
          checked={settings.scheduleTimeForTasks}
          onChange={(event) => void onSave({ scheduleTimeForTasks: event.target.checked })}
          disabled={saving}
        />
        <span>
          <strong>Schedule time for tasks</strong>
          <span className="muted block">Create calendar blocks when tasks need focus time</span>
        </span>
      </label>

      <div className="meta-box">
        <div>Sync mode: {syncMode}</div>
        {metadata.lastSyncAt ? (
          <div>Last sync: {new Date(String(metadata.lastSyncAt)).toLocaleString()}</div>
        ) : null}
        {watchWarning ? <div className="error small">{watchWarning}</div> : null}
      </div>
    </div>
  );
}

export function AuditPage() {
  const [logs, setLogs] = useState<Array<{ id: string; eventType: string; createdAt: string; payload: unknown }>>([]);

  useEffect(() => {
    api.audit().then(setLogs).catch(console.error);
  }, []);

  return (
    <div className="page">
      <header className="header">
        <div>
          <h1>Audit log</h1>
          <p className="muted">Recent sync decisions and actions</p>
        </div>
        <nav>
          <Link to="/dashboard">Dashboard</Link>
          <Link to="/connections">Connections</Link>
        </nav>
      </header>
      <div className="card">
        {logs.length === 0 ? <p className="muted">No activity yet.</p> : null}
        <ul className="audit-list">
          {logs.map((log) => (
            <li key={log.id}>
              <strong>{log.eventType}</strong>
              <span>{new Date(log.createdAt).toLocaleString()}</span>
              <pre>{JSON.stringify(log.payload, null, 2)}</pre>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
