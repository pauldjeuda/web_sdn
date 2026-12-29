import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { config } from './config.js';
import type { Role } from '@sdn/shared';

export type SdnEvent = {
  id: string;
  type: string;
  occurred_at: string;
  minimum_role: Role;
  data: Record<string, unknown>;
};

const channel = 'sdn:events:v1';
const publisher = new Redis(config.REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 2 });

export async function publishSdnEvent(input: Omit<SdnEvent, 'id' | 'occurred_at'>): Promise<void> {
  try {
    if (publisher.status === 'wait') await publisher.connect();
    const event: SdnEvent = { ...input, id: randomUUID(), occurred_at: new Date().toISOString() };
    await publisher.publish(channel, JSON.stringify(event));
  } catch (error) {
    process.stderr.write(
      `Publication événement ignorée : ${error instanceof Error ? error.message : 'Redis indisponible'}\n`,
    );
  }
}

export async function subscribeSdnEvents(
  onEvent: (event: SdnEvent) => void,
): Promise<() => Promise<void>> {
  const subscriber = new Redis(config.REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 2 });
  await subscriber.connect();
  await subscriber.subscribe(channel);
  subscriber.on('message', (_channel, payload) => {
    try {
      const value = JSON.parse(payload) as SdnEvent;
      if (
        value &&
        typeof value.type === 'string' &&
        typeof value.minimum_role === 'string' &&
        value.data &&
        typeof value.data === 'object'
      )
        onEvent(value);
    } catch {
      /* Ignore malformed internal events. */
    }
  });
  return async () => {
    await subscriber.quit();
  };
}

export async function closeEventPublisher(): Promise<void> {
  if (publisher.status === 'ready') await publisher.quit();
  else publisher.disconnect();
}
