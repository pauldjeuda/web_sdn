import type { Criteria } from './types.js';

type Cidr = { address: number; prefix: number };
function parseIpv4(value: string): number | undefined {
  const parts = value.split('.');
  if (parts.length !== 4) return undefined;
  let result = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return undefined;
    const octet = Number(part);
    if (octet > 255) return undefined;
    result = (result * 256 + octet) >>> 0;
  }
  return result >>> 0;
}
export function parseCidr(value: string): Cidr | undefined {
  const [ip, rawPrefix, extra] = value.split('/');
  if (!ip || extra !== undefined) return undefined;
  const address = parseIpv4(ip);
  const prefix = rawPrefix === undefined ? 32 : Number(rawPrefix);
  if (address === undefined || !Number.isInteger(prefix) || prefix < 0 || prefix > 32)
    return undefined;
  return { address, prefix };
}
function mask(prefix: number): number {
  return prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
}
export function cidrContains(a: string, b: string): boolean {
  const left = parseCidr(a);
  const right = parseCidr(b);
  if (!left || !right || left.prefix > right.prefix) return false;
  return (left.address & mask(left.prefix)) === (right.address & mask(left.prefix));
}
export function cidrsOverlap(a: string, b: string): boolean {
  return cidrContains(a, b) || cidrContains(b, a);
}
const cidrFields = new Set(['ipv4_src', 'ipv4_dst']);
function includesValue(a: unknown, b: unknown, key: string): boolean {
  if (a === undefined) return true;
  if (b === undefined) return false;
  if (cidrFields.has(key))
    return typeof a === 'string' && typeof b === 'string' && cidrContains(a, b);
  return a === b;
}
export function overlap(a: Criteria, b: Criteria): boolean {
  for (const key of Object.keys(a) as (keyof Criteria)[]) {
    const left = a[key];
    const right = b[key];
    if (left === undefined || right === undefined) continue;
    if (cidrFields.has(key)) {
      if (typeof left !== 'string' || typeof right !== 'string' || !cidrsOverlap(left, right))
        return false;
    } else if (left !== right) return false;
  }
  return true;
}
export function covers(general: Criteria, specific: Criteria): boolean {
  return (Object.keys(general) as (keyof Criteria)[]).every((key) =>
    includesValue(general[key], specific[key], key),
  );
}
export function canonicalCriteria(criteria: Criteria): string {
  const entries: Array<[string, unknown]> = Object.entries(criteria)
    .filter((entry) => entry[1] !== undefined)
    .map(([key, value]): [string, unknown] => [
      key,
      typeof value === 'string' && key.startsWith('eth_') ? value.toLowerCase() : value,
    ]);
  entries.sort(([left], [right]) => left.localeCompare(right));
  const normalized = Object.fromEntries(entries);
  return JSON.stringify(normalized);
}
export function matches(
  criteria: Criteria,
  packet: {
    in_port?: number;
    eth_src?: string;
    eth_dst?: string;
    eth_type?: number;
    ip_proto?: number;
    ipv4_src?: string;
    ipv4_dst?: string;
    tcp_src?: number;
    tcp_dst?: number;
    udp_src?: number;
    udp_dst?: number;
  },
): boolean {
  for (const key of Object.keys(criteria) as (keyof Criteria)[]) {
    const expected = criteria[key];
    const actual = packet[key as keyof typeof packet];
    if (expected === undefined) continue;
    if (actual === undefined) return false;
    if (cidrFields.has(key)) {
      if (
        typeof expected !== 'string' ||
        typeof actual !== 'string' ||
        !cidrContains(expected, actual)
      )
        return false;
    } else if (expected !== actual) return false;
  }
  return true;
}
