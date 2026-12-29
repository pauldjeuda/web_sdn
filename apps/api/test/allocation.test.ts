import { describe, expect, it } from 'vitest';
import { IP_POOL, nextDpid, pickFreeIp, pickFreeMac, randomMac } from '../src/allocation.js';

describe('attribution des adresses (CU4)', () => {
  it('attribue la plus petite IP libre et réutilise une adresse libérée', () => {
    expect(pickFreeIp([])).toBe('10.10.0.100');
    expect(pickFreeIp(['10.10.0.100', '10.10.0.101', null])).toBe('10.10.0.102');
    expect(pickFreeIp(['10.10.0.100', '10.10.0.102'])).toBe('10.10.0.101');
  });
  it('signale un bloc épuisé par null (quota)', () => {
    const all = Array.from(
      { length: IP_POOL.last - IP_POOL.first + 1 },
      (_, i) => `${IP_POOL.prefix}${IP_POOL.first + i}`,
    );
    expect(pickFreeIp(all)).toBeNull();
  });
  it('100 attributions successives ne produisent aucune collision', () => {
    const used: string[] = [];
    for (let i = 0; i < 100; i += 1) {
      const ip = pickFreeIp(used)!;
      expect(used).not.toContain(ip);
      used.push(ip);
    }
    expect(new Set(used).size).toBe(100);
  });
  it('les MAC sont localement administrées, uniques et rejouées en cas de collision', () => {
    expect(randomMac()).toMatch(/^02(:[0-9a-f]{2}){5}$/);
    const first = Buffer.from([1, 2, 3, 4, 5]);
    const second = Buffer.from([9, 9, 9, 9, 9]);
    const queue = [first, first, second];
    expect(pickFreeMac(new Set(['02:01:02:03:04:05']), () => queue.shift()!)).toBe(
      '02:09:09:09:09:09',
    );
    expect(() => pickFreeMac(new Set(['02:01:02:03:04:05']), () => first)).toThrow(
      'MAC_POOL_EXHAUSTED',
    );
  });
  it('les DPID croissent et ne sont jamais réutilisés', () => {
    expect(nextDpid([])).toBe('0000000000000001');
    expect(nextDpid(['0000000000000001', '000000000000000a'])).toBe('000000000000000b');
  });
});
