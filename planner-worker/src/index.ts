import { Worker } from 'bullmq';
import {
  getConfig,
  getRedisConnection,
  QUEUE_NAMES,
  type ExecuteJobData,
  type IngestJobData,
  type NormalizedEvent,
  type PolicyJobData,
} from '@planner/common';
import { LearningRepository } from '@planner/db';
import { ConnectionRepository } from '@planner/db';
import {
  pollGoogleCalendar,
  pollMicrosoftTodo,
  refreshExpiringTokens,
  renewGoogleCalendarWatches,
} from './jobs/maintenance.js';
import { ExecutorService } from './services/executor.js';
import { IngestService, PolicyWorkerService } from './services/ingest.js';

async function startWorkers(): Promise<void> {
  getConfig();
  const concurrency = getConfig().WORKER_CONCURRENCY;

  const ingestService = new IngestService();
  const policyService = new PolicyWorkerService();
  const executorService = new ExecutorService();
  const learningRepo = new LearningRepository();

  const workers = [
    new Worker<IngestJobData>(
      QUEUE_NAMES.INGEST,
      async (job) => {
        await ingestService.processEvent(job.data as NormalizedEvent);
      },
      { connection: getRedisConnection(), concurrency },
    ),
    new Worker<PolicyJobData>(
      QUEUE_NAMES.POLICY,
      async (job) => {
        await policyService.processPolicyJob(job.data);
      },
      { connection: getRedisConnection(), concurrency },
    ),
    new Worker<ExecuteJobData>(
      QUEUE_NAMES.EXECUTE,
      async (job) => {
        await executorService.execute({
          syncJobId: job.data.syncJobId,
          userId: job.data.userId,
          workItemId: job.data.workItemId,
          sourceConnectionId: job.data.sourceConnectionId,
          correlationId: job.data.correlationId,
          decision: job.data.decision,
        });
        await learningRepo.inferWorkingHours(job.data.userId);
      },
      { connection: getRedisConnection(), concurrency },
    ),
  ];

  const connections = new ConnectionRepository();
  const intervals = [
    setInterval(() => void pollMicrosoftTodo(connections, ingestService), 60_000),
    setInterval(() => void pollGoogleCalendar(connections, ingestService), 60_000),
    setInterval(() => void refreshExpiringTokens(), 15 * 60_000),
    setInterval(() => void renewGoogleCalendarWatches(), 6 * 60 * 60_000),
  ];

  console.log(`Planner worker started with concurrency ${concurrency}`);

  let shuttingDown = false;
  async function shutdown(signal: string) {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    console.log(`${signal} received, shutting down worker...`);
    for (const interval of intervals) {
      clearInterval(interval);
    }
    await Promise.all(workers.map((worker) => worker.close()));
    process.exit(0);
  }

  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
}

startWorkers().catch((error) => {
  console.error(error);
  process.exit(1);
});
