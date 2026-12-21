import { Queue } from 'bullmq';
import { config } from './config.js';

const redisUrl = new URL(config.REDIS_URL);
const connection = {
  host: redisUrl.hostname,
  port: Number(redisUrl.port || 6379),
  ...(redisUrl.username ? { username: decodeURIComponent(redisUrl.username) } : {}),
  ...(redisUrl.password ? { password: decodeURIComponent(redisUrl.password) } : {}),
  ...(redisUrl.protocol === 'rediss:' ? { tls: {} } : {}),
  ...(/^\/\d+$/.test(redisUrl.pathname) ? { db: Number(redisUrl.pathname.slice(1)) } : {}),
  maxRetriesPerRequest: null,
};

export type OperationJob = { operationId: string };
export const operationsQueue = new Queue<OperationJob>('sdn-operations', { connection });
export { connection as queueConnection };
