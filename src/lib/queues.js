import IORedis from 'ioredis';
import { Queue } from 'bullmq';

export const UPLOAD_QUEUE_NAME = 'videohub-video-jobs';

export function createQueueConnection(redisUrl) {
  return new IORedis(redisUrl, { maxRetriesPerRequest: null, enableReadyCheck: true });
}

export function createUploadQueue(connection) {
  return new Queue(UPLOAD_QUEUE_NAME, {
    connection,
    defaultJobOptions: {
      attempts: 4,
      backoff: { type: 'exponential', delay: 5000 },
      removeOnComplete: { age: 604800, count: 10000 },
      removeOnFail: false
    }
  });
}
