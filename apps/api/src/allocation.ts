import { randomBytes } from 'node:crypto';

/**
 * Attribution des adresses (CU4) : sans collision par hôte.
 * - IP : plus petite adresse libre du bloc 10.10.0.100–10.10.0.199 (réservé aux machines créées par la plateforme) ;
 * - MAC : adresse localement administrée `02:…` tirée au hasard, rejouée tant qu'elle est déjà prise ;
 * - DPID : entier croissant (jamais réutilisé, même après suppression), 16 chiffres hexadécimaux.
 * La contrainte d'unicité en base (migration 004) est le dernier garde-fou contre les courses entre requêtes.
 */
export const IP_POOL = { prefix: '10.10.0.', first: 100, last: 199 } as const;

export function pickFreeIp(used: Iterable<string | null>): string | null {
  const taken = new Set(used);
  for (let host = IP_POOL.first; host <= IP_POOL.last; host += 1) {
    const candidate = `${IP_POOL.prefix}${host}`;
    if (!taken.has(candidate)) return candidate;
  }
  return null;
}
export function randomMac(random: (size: number) => Buffer = randomBytes): string {
  const bytes = random(5);
  return `02:${[...bytes].map((value) => value.toString(16).padStart(2, '0')).join(':')}`;
}
export function pickFreeMac(
  used: Set<string>,
  random: (size: number) => Buffer = randomBytes,
): string {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const mac = randomMac(random);
    if (!used.has(mac)) return mac;
  }
  throw new Error('MAC_POOL_EXHAUSTED');
}
export function nextDpid(existing: Iterable<string>): string {
  let max = 0n;
  for (const value of existing) {
    const n = BigInt(`0x${value}`);
    if (n > max) max = n;
  }
  return (max + 1n).toString(16).padStart(16, '0');
}
