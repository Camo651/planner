import { Queue, type ConnectionOptions } from 'bullmq';
import { getConfig } from '../config/env.js';
import type { NormalizedEvent } from '../types/domain.js';
import type { PolicyDecision } from '../policy/index.js';

export const QUEUE_NAMES = {
  INGEST: 'planner-ingest',
  POLICY: 'planner-policy',
  EXECUTE: 'planner-execute',
} as const;

export function getRedisConnection(): ConnectionOptions {
  return {
    url: getConfig().REDIS_URL,
    maxRetriesPerRequest: null,
  };
}

export function createQueue(name: string): Queue {
  return new Queue(name, { connection: getRedisConnection() });
}

export type IngestJobData = NormalizedEvent;

export type PolicyJobData = {
  syncJobId: string;
  userId: string;
  workItemId: string;
  correlationId: string;
};

export type ExecuteJobData = {
  syncJobId: string;
  userId: string;
  workItemId: string;
  correlationId: string;
  sourceConnectionId: string;
  decision: PolicyDecision;
};
