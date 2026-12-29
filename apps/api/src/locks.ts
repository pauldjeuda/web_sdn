import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';

/**
 * Verrou par élément (RG8) : « un élément en cours de modification est verrouillé ; une autre demande est refusée ».
 * - acquisition atomique (SET NX PX) avec jeton propre au détenteur ;
 * - renouvellement automatique tant que l'opération dure (compare-and-pexpire, script Lua) ;
 * - libération sûre : on ne supprime la clé que si le jeton est le nôtre (compare-and-delete, script Lua).
 */
const RELEASE =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";
const RENEW =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) else return 0 end";

export type LockHandle = {
  keys: string[];
  assertHeld: () => void;
  release: () => Promise<void>;
  readonly lost: boolean;
};
export class TargetBusyError extends Error {
  constructor(readonly key: string) {
    super('TARGET_BUSY');
  }
}

export const lockKey = (type: string, id: string): string => `sdn:lock:${type}:${id}`;

export async function acquireLocks(
  redis: Redis,
  keys: string[],
  options: { ttlMs: number; waitMs: number },
): Promise<LockHandle> {
  const ordered = [...new Set(keys)].sort(); // ordre fixe : pas d'interblocage entre opérations multi-éléments
  const token = randomUUID();
  const held: string[] = [];
  const deadline = Date.now() + options.waitMs;
  const releaseHeld = async (): Promise<void> => {
    for (const key of held.splice(0).reverse()) await redis.eval(RELEASE, 1, key, token);
  };
  try {
    for (const key of ordered) {
      for (;;) {
        if ((await redis.set(key, token, 'PX', options.ttlMs, 'NX')) === 'OK') {
          held.push(key);
          break;
        }
        if (Date.now() >= deadline) throw new TargetBusyError(key);
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
  } catch (error) {
    await releaseHeld();
    throw error;
  }
  let lost = false;
  const timer = setInterval(
    () => {
      void (async () => {
        for (const key of held)
          if (Number(await redis.eval(RENEW, 1, key, token, String(options.ttlMs))) !== 1)
            lost = true;
      })().catch(() => {
        lost = true;
      });
    },
    Math.max(100, Math.floor(options.ttlMs / 3)),
  );
  timer.unref();
  return {
    keys: ordered,
    get lost() {
      return lost;
    },
    assertHeld: () => {
      if (lost) throw new Error('LOCK_LOST');
    },
    release: async () => {
      clearInterval(timer);
      await releaseHeld();
    },
  };
}
