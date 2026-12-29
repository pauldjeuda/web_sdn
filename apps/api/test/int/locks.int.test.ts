import { Redis } from 'ioredis';
import { afterAll, describe, expect, it } from 'vitest';
import { acquireLocks, lockKey, TargetBusyError } from '../../src/locks.js';
import { sleep } from './harness.js';

const redis = new Redis('redis://127.0.0.1:6379', { maxRetriesPerRequest: 1 });
afterAll(() => {
  redis.disconnect();
});
const key = (): string => lockKey('test', crypto.randomUUID());

describe('RG8 · verrous Redis', () => {
  it('RG8 un second détenteur est refusé tant que le premier tient le verrou', async () => {
    const k = key();
    const first = await acquireLocks(redis, [k], { ttlMs: 5000, waitMs: 0 });
    await expect(acquireLocks(redis, [k], { ttlMs: 5000, waitMs: 200 })).rejects.toBeInstanceOf(
      TargetBusyError,
    );
    await first.release();
    const again = await acquireLocks(redis, [k], { ttlMs: 5000, waitMs: 0 });
    await again.release();
  });
  it('RG8 le verrou est renouvelé automatiquement pendant une opération plus longue que le TTL', async () => {
    const k = key();
    const handle = await acquireLocks(redis, [k], { ttlMs: 600, waitMs: 0 });
    await sleep(1800);
    expect(await redis.exists(k)).toBe(1);
    expect(handle.lost).toBe(false);
    await handle.release();
    expect(await redis.exists(k)).toBe(0);
  });
  it('RG8 la libération ne supprime pas le verrou d’un autre détenteur (compare-and-delete)', async () => {
    const k = key();
    const handle = await acquireLocks(redis, [k], { ttlMs: 5000, waitMs: 0 });
    await redis.set(k, 'autre-detenteur', 'PX', 5000); // simule l'expiration puis la reprise par un tiers
    await handle.release();
    expect(await redis.get(k)).toBe('autre-detenteur');
    await redis.del(k);
  });
  it('RG8 un verrou perdu est détecté (assertHeld lève) et le renouvellement ne vole pas la clé', async () => {
    const k = key();
    const handle = await acquireLocks(redis, [k], { ttlMs: 600, waitMs: 0 });
    await redis.set(k, 'autre-detenteur', 'PX', 5000);
    await sleep(900);
    expect(handle.lost).toBe(true);
    expect(() => handle.assertHeld()).toThrow();
    expect(await redis.get(k)).toBe('autre-detenteur');
    await handle.release();
    await redis.del(k);
  });
  it('RG8 acquisition multi-clés atomique : un échec libère les clés déjà prises', async () => {
    const a = key();
    const b = key();
    await redis.set(b, 'occupe', 'PX', 5000);
    await expect(acquireLocks(redis, [a, b], { ttlMs: 5000, waitMs: 150 })).rejects.toBeInstanceOf(
      TargetBusyError,
    );
    expect(await redis.exists(a)).toBe(0);
    await redis.del(b);
  });
});
