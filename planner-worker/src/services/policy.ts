import {
  HARD_RULES,
  POLICY_SYSTEM_PROMPT,
  applyConfidenceGating,
  enforceHardRules,
  estimateHoursFromPoints,
  getConfig,
  policyDecisionSchema,
  type PolicyContext,
  type PolicyDecision,
} from '@planner/common';

export class PolicyService {
  async decide(context: PolicyContext): Promise<PolicyDecision> {
    const config = getConfig();

    if (!config.ANTHROPIC_API_KEY) {
      return this.heuristicDecision(context);
    }

    try {
      const response = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': config.ANTHROPIC_API_KEY,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: config.ANTHROPIC_MODEL,
          max_tokens: 1024,
          system: POLICY_SYSTEM_PROMPT,
          messages: [
            {
              role: 'user',
              content: JSON.stringify({
                hardRules: HARD_RULES,
                context,
              }),
            },
          ],
        }),
      });

      if (!response.ok) {
        return this.heuristicDecision(context);
      }

      const data = (await response.json()) as {
        content: Array<{ type: string; text?: string }>;
      };
      const text = data.content.find((part) => part.type === 'text')?.text ?? '{}';
      const jsonMatch = text.match(/\{[\s\S]*\}/);
      const parsed = policyDecisionSchema.safeParse(JSON.parse(jsonMatch?.[0] ?? text));
      if (!parsed.success) {
        return this.heuristicDecision(context);
      }

      const gated = applyConfidenceGating(parsed.data);
      return enforceHardRules(gated, context);
    } catch {
      return this.heuristicDecision(context);
    }
  }

  heuristicDecision(context: PolicyContext): PolicyDecision {
    const { trigger, listMapping } = context;
    const domain =
      trigger.workItem.domain !== 'unknown'
        ? trigger.workItem.domain
        : trigger.connector === 'linear'
          ? 'work'
          : trigger.workItem.labels.some((label) => /personal|home/i.test(label))
            ? 'personal'
            : 'unknown';

    const actions: PolicyDecision['actions'] = [];

    if (trigger.connector === 'linear' && domain === 'work' && trigger.eventType !== 'deleted') {
      if (context.integrationSettings.microsoftTodo?.writeEnabled !== false) {
        actions.push({
          connector: 'microsoft-todo',
          type: 'create',
          params: {
            title: trigger.workItem.title,
            listKind: 'work',
            listId: listMapping.workListId,
          },
        });
      }
    }

    if (
      (trigger.connector === 'microsoft-todo' || domain === 'personal') &&
      trigger.eventType !== 'deleted' &&
      context.integrationSettings.googleCalendar?.scheduleTimeForTasks !== false
    ) {
      const schedule = this.defaultSchedule(context, domain);
      actions.push({
        connector: 'google-calendar',
        type: 'create',
        params: {
          title: trigger.workItem.title,
          start: schedule.start,
          end: schedule.end,
        },
      });
    }

    const decision: PolicyDecision = {
      classification: { domain, confidence: 0.75 },
      rationale: 'Heuristic fallback policy applied.',
      actions,
      schedule:
        actions.find((action) => action.connector === 'google-calendar')?.params.start &&
        actions.find((action) => action.connector === 'google-calendar')?.params.end
          ? {
              start: String(
                actions.find((action) => action.connector === 'google-calendar')?.params.start,
              ),
              end: String(
                actions.find((action) => action.connector === 'google-calendar')?.params.end,
              ),
              reason: domain === 'personal' ? 'Personal evening slot' : 'Work afternoon slot',
            }
          : undefined,
      promptVersion: 'heuristic-v1',
    };

    return enforceHardRules(applyConfidenceGating(decision), context);
  }

  private defaultSchedule(context: PolicyContext, domain: string): { start: string; end: string } {
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);

    if (domain === 'personal') {
      tomorrow.setHours(19, 0, 0, 0);
    } else {
      tomorrow.setHours(14, 0, 0, 0);
    }

    let durationMs = 60 * 60 * 1000;
    if (context.trigger.connector === 'linear') {
      const estimate = (context.trigger.workItem.metadata as { estimate?: number | null }).estimate;
      const mapping = context.integrationSettings.linear?.estimateHours;
      if (mapping) {
        const hours = estimateHoursFromPoints(
          estimate,
          mapping as Record<'0' | '1' | '2' | '3' | '5' | '8', number>,
        );
        durationMs = Math.max(hours, 0.25) * 60 * 60 * 1000;
      }
    }

    const end = new Date(tomorrow.getTime() + durationMs);
    return { start: tomorrow.toISOString(), end: end.toISOString() };
  }
}

export async function buildPolicyContext(params: {
  userId: string;
  timezone: string;
  workingHours?: { start: string; end: string; days: number[] };
  trigger: PolicyContext['trigger'];
  linkedItems: PolicyContext['linkedItems'];
  preferences: PolicyContext['preferences'];
  calendarSummary: PolicyContext['calendarSummary'];
  listMapping: PolicyContext['listMapping'];
  integrationSettings?: PolicyContext['integrationSettings'];
}): Promise<PolicyContext> {
  return {
    user: {
      id: params.userId,
      timezone: params.timezone,
      workingHours: params.workingHours,
    },
    trigger: params.trigger,
    linkedItems: params.linkedItems,
    preferences: params.preferences,
    calendarSummary: params.calendarSummary,
    listMapping: params.listMapping,
    integrationSettings: params.integrationSettings ?? {},
    hardRules: [...HARD_RULES],
  };
}
