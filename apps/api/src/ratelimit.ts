import { createHash } from 'node:crypto';
import type { Redis } from 'ioredis';

export type LimitResult = { allowed: boolean; count: number; retryAfterSec: number };

/** Fenêtre fixe dans Redis. `key` est préfixée ; les identifiants sensibles doivent être hachés par l'appelant. */
export async function hit(
  redis: Redis,
  key: string,
  max: number,
  windowSec: number,
): Promise<LimitResult> {
  if (redis.status === 'wait') await redis.connect();
  const redisKey = `rate:${key}`;
  const count = await redis.incr(redisKey);
  if (count === 1) await redis.expire(redisKey, windowSec);
  const ttl = count === 1 ? windowSec : Math.max(await redis.ttl(redisKey), 1);
  if (ttl < 0) await redis.expire(redisKey, windowSec);
  return { allowed: count <= max, count, retryAfterSec: ttl > 0 ? ttl : windowSec };
}
/** Rend un essai à la fenêtre (connexion réussie) sans jamais descendre sous zéro. */
export async function refund(redis: Redis, key: string): Promise<void> {
  if (redis.status === 'wait') await redis.connect();
  const redisKey = `rate:${key}`;
  if ((await redis.decr(redisKey)) <= 0) await redis.del(redisKey);
}
export const digest = (value: string): string =>
  createHash('sha256').update(value).digest('hex').slice(0, 32);
