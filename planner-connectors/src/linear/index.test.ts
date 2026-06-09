import { describe, expect, it } from 'vitest';
import { LinearConnector } from '../linear/index.js';

describe('LinearConnector', () => {
  it('maps issue payload to canonical work item', () => {
    const connector = new LinearConnector();
    const workItem = connector.toCanonical(
      {
        externalId: 'issue-1',
        payload: {
          id: 'issue-1',
          title: 'Fix auth bug',
          description: 'OAuth callback failing',
          priority: 2,
          state: { name: 'In Progress', type: 'started' },
          assignee: { id: 'u1', name: 'Alex', email: 'alex@company.com' },
          team: { name: 'Platform' },
        },
      },
      '00000000-0000-0000-0000-000000000001',
    );

    expect(workItem.kind).toBe('issue');
    expect(workItem.domain).toBe('work');
    expect(workItem.status).toBe('in_progress');
    expect(workItem.priority).toBe('high');
    expect(workItem.assignee).toBe('alex@company.com');
  });

  it('maps webhook payload data to canonical work item', () => {
    const connector = new LinearConnector();
    const workItem = connector.toCanonical(
      {
        externalId: 'issue-1',
        payload: {
          action: 'create',
          type: 'Issue',
          data: {
            id: 'issue-1',
            title: 'Webhook issue',
            priority: 1,
            state: { name: 'Todo', type: 'unstarted' },
            labels: [{ name: 'bug' }],
            team: { name: 'Platform' },
          },
        },
      },
      '00000000-0000-0000-0000-000000000001',
    );

    expect(workItem.title).toBe('Webhook issue');
    expect(workItem.labels).toEqual(['bug']);
  });
});
