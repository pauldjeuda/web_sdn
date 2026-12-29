const PREFIX = '53444E';
const MASK = (1n << 40n) - 1n;
export function cookieForRule(id: number | bigint): string {
  if (BigInt(id) < 0n) throw new RangeError('Rule ID must be non-negative');
  return `0x${PREFIX}${(BigInt(id) & MASK).toString(16).padStart(10, '0')}`;
}
export function isManagedCookie(cookie: string): boolean {
  return /^0x53444e[0-9a-f]{10}$/i.test(cookie);
}
export function ruleIdFromCookie(cookie: string): bigint | undefined {
  if (!isManagedCookie(cookie)) return undefined;
  return BigInt(`0x${cookie.slice(-10)}`);
}
