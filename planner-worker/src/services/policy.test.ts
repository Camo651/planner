import { describe, expect, it } from 'vitest';
import {
  applyConfidenceGating,
  enforceHardRules,
  type PolicyContext,
  type PolicyDecision,
} from '@planner/common';

const baseContext: PolicyContext = {
  user: { id: '00000000-0000-0000-0000-000000000001', timezone: 'UTC' },
  trigger: {
    connector: 'microsoft-todo',
    eventType: 'created',
    workItem: {
      userId: '00000000-0000-0000-0000-000000000001',
      kind: 'task',
      title: 'Buy groceries',
      status: 'open',
      priority: 'none',
      domain: 'personal',
      labels: ['Personal'],
      provenance: {
        originConnector: 'microsoft-todo',
        originExternalId: 'task-1',
        lastModifiedBy: 'user',
        syncGeneration: 0,
      },
      metadata: {},
    },
  },
  linkedItems: [],
  preferences: [],
  calendarSummary: { busyBlocks: [] },
  listMapping: { personalListId: 'list-personal' },
  integrationSettings: {},
  hardRules: [],
};

describe('policy hard rules', () => {
  it('suppresses Linear actions for personal tasks', () => {
    const decision: PolicyDecision = {
      classification: { domain: 'personal', confidence: 0.9 },
      rationale: 'test',
      actions: [
        { connector: 'linear', type: 'create', params: { title: 'Should not happen' } },
        { connector: 'google-calendar', type: 'create', params: { title: 'Groceries' } },
      ],
      promptVersion: 'test',
    };

    const result = enforceHardRules(decision, baseContext);
    expect(result.actions.some((action) => action.connector === 'linear')).toBe(false);
    expect(result.suppress?.some((item) => item.connector === 'linear')).toBe(true);
  });

  it('gates calendar actions on low confidence', () => {
    const decision: PolicyDecision = {
      classification: { domain: 'work', confidence: 0.4 },
      rationale: 'test',
      actions: [
        { connector: 'microsoft-todo', type: 'create', params: { title: 'Work task' } },
        { connector: 'google-calendar', type: 'create', params: { title: 'Focus' } },
      ],
      promptVersion: 'test',
    };

    const result = applyConfidenceGating(decision);
    expect(result.actions.some((action) => action.connector === 'google-calendar')).toBe(false);
    expect(result.actions.some((action) => action.connector === 'microsoft-todo')).toBe(true);
  });
});
