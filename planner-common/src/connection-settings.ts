export const LINEAR_ESTIMATE_POINTS = ['0', '1', '2', '3', '5', '8'] as const;
export type LinearEstimatePoint = (typeof LINEAR_ESTIMATE_POINTS)[number];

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
  estimateHours: Record<LinearEstimatePoint, number>;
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

export function defaultLinearEstimateHours(): Record<LinearEstimatePoint, number> {
  return { '0': 0, '1': 1, '2': 2, '3': 4, '5': 8, '8': 16 };
}

export function defaultLinearIssueFilter(): LinearIssueFilter {
  return {
    assigneeIsMe: true,
    teamNames: [],
    stateNames: [],
    labelNames: [],
    priorities: [],
  };
}

export function defaultSettingsForConnector(connector: 'linear'): LinearConnectionSettings;
export function defaultSettingsForConnector(connector: 'microsoft-todo'): MicrosoftTodoConnectionSettings;
export function defaultSettingsForConnector(connector: 'google-calendar'): GoogleCalendarConnectionSettings;
export function defaultSettingsForConnector(
  connector: 'linear' | 'microsoft-todo' | 'google-calendar',
): ConnectionSettings {
  const base = { readEnabled: true, writeEnabled: true };

  switch (connector) {
    case 'linear':
      return {
        ...base,
        issueFilter: defaultLinearIssueFilter(),
        estimateHours: defaultLinearEstimateHours(),
      };
    case 'microsoft-todo':
      return {
        ...base,
        enabledListIds: [],
      };
    case 'google-calendar':
      return {
        ...base,
        scheduleTimeForTasks: true,
      };
  }
}

export function parseConnectionSettings(
  connector: 'linear' | 'microsoft-todo' | 'google-calendar',
  metadata: unknown,
): ConnectionSettings {
  const raw = (metadata as { settings?: Record<string, unknown> } | null)?.settings ?? {};

  if (connector === 'linear') {
    const defaults = defaultSettingsForConnector('linear');
    const issueFilter = {
      ...defaults.issueFilter,
      ...(raw.issueFilter as Partial<LinearIssueFilter> | undefined),
    };
    return {
      ...defaults,
      readEnabled: typeof raw.readEnabled === 'boolean' ? raw.readEnabled : defaults.readEnabled,
      writeEnabled: typeof raw.writeEnabled === 'boolean' ? raw.writeEnabled : defaults.writeEnabled,
      issueFilter,
      estimateHours: {
        ...defaults.estimateHours,
        ...(raw.estimateHours as Partial<Record<LinearEstimatePoint, number>> | undefined),
      },
    };
  }

  if (connector === 'microsoft-todo') {
    const defaults = defaultSettingsForConnector('microsoft-todo');
    return {
      ...defaults,
      readEnabled: typeof raw.readEnabled === 'boolean' ? raw.readEnabled : defaults.readEnabled,
      writeEnabled: typeof raw.writeEnabled === 'boolean' ? raw.writeEnabled : defaults.writeEnabled,
      enabledListIds: Array.isArray(raw.enabledListIds)
        ? (raw.enabledListIds as string[])
        : defaults.enabledListIds,
    };
  }

  const defaults = defaultSettingsForConnector('google-calendar');
  return {
    ...defaults,
    readEnabled: typeof raw.readEnabled === 'boolean' ? raw.readEnabled : defaults.readEnabled,
    writeEnabled: typeof raw.writeEnabled === 'boolean' ? raw.writeEnabled : defaults.writeEnabled,
    scheduleTimeForTasks:
      typeof raw.scheduleTimeForTasks === 'boolean'
        ? raw.scheduleTimeForTasks
        : defaults.scheduleTimeForTasks,
  };
}

export function mergeConnectionSettings(
  connector: 'linear' | 'microsoft-todo' | 'google-calendar',
  metadata: unknown,
  patch: Record<string, unknown>,
): ConnectionSettings {
  const current = parseConnectionSettings(connector, metadata);

  if (connector === 'linear') {
    const linear = current as LinearConnectionSettings;
    return {
      ...linear,
      ...patch,
      issueFilter: patch.issueFilter
        ? { ...linear.issueFilter, ...(patch.issueFilter as Partial<LinearIssueFilter>) }
        : linear.issueFilter,
      estimateHours: patch.estimateHours
        ? {
            ...linear.estimateHours,
            ...(patch.estimateHours as Partial<Record<LinearEstimatePoint, number>>),
          }
        : linear.estimateHours,
    };
  }

  if (connector === 'microsoft-todo') {
    return { ...(current as MicrosoftTodoConnectionSettings), ...patch };
  }

  return { ...(current as GoogleCalendarConnectionSettings), ...patch };
}

type LinearIssueLike = {
  assignee?: { email?: string; name?: string } | null;
  team?: { name?: string } | null;
  state?: { name?: string } | null;
  priority?: number | null;
  labels?: Array<{ name?: string } | string> | null;
  estimate?: number | null;
};

export function passesLinearIssueFilter(
  issue: LinearIssueLike,
  filter: LinearIssueFilter,
  userEmail?: string,
): boolean {
  if (filter.assigneeIsMe) {
    if (!userEmail) {
      return false;
    }
    const assigneeEmail = issue.assignee?.email?.toLowerCase();
    if (assigneeEmail !== userEmail.toLowerCase()) {
      return false;
    }
  }

  if (filter.teamNames.length > 0) {
    const teamName = issue.team?.name?.toLowerCase();
    if (!teamName || !filter.teamNames.some((name) => name.toLowerCase() === teamName)) {
      return false;
    }
  }

  if (filter.stateNames.length > 0) {
    const stateName = issue.state?.name?.toLowerCase();
    if (!stateName || !filter.stateNames.some((name) => name.toLowerCase() === stateName)) {
      return false;
    }
  }

  if (filter.priorities.length > 0) {
    const priority = issue.priority ?? 0;
    if (!filter.priorities.includes(priority)) {
      return false;
    }
  }

  if (filter.labelNames.length > 0) {
    const labels = (issue.labels ?? []).map((label) =>
      typeof label === 'string' ? label.toLowerCase() : (label.name ?? '').toLowerCase(),
    );
    if (!filter.labelNames.some((name) => labels.includes(name.toLowerCase()))) {
      return false;
    }
  }

  return true;
}

export function estimateHoursFromPoints(
  estimate: number | null | undefined,
  mapping: Record<LinearEstimatePoint, number>,
): number {
  const key = String(estimate ?? 0) as LinearEstimatePoint;
  if (key in mapping) {
    return mapping[key];
  }
  return mapping['1'] ?? 1;
}
