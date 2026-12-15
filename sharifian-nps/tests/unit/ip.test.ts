import { describe, expect, it } from 'vitest';
import { isPublicIp } from '../../src/core/ip.ts';

describe('isPublicIp (D162)', () => {
  it('public IPv4 and IPv6 addresses identify a visitor', () => {
    for (const ip of ['5.160.10.20', '203.0.113.9', '::ffff:91.98.1.2', '2a01:4f8::1']) expect(isPublicIp(ip), ip).toBe(true);
  });
  it('no address, loopback, private, link-local, carrier NAT or a socket path does not', () => {
    for (const ip of [undefined, null, '', '127.0.0.1', '::1', '::ffff:127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.1',
      '192.168.1.5', '169.254.1.1', '100.64.0.1', '0.0.0.0', '::', 'fd00::1', 'fe80::1', '/tmp/passenger.sock', 'unknown']) {
      expect(isPublicIp(ip), String(ip)).toBe(false);
    }
    expect(isPublicIp('172.32.0.1')).toBe(true);
  });
});
