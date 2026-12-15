// Whether an address can stand for one visitor. Behind Passenger or LiteSpeed on shared hosting (cPanel) the
// app may see no address at all (a Unix socket), a loopback or a private one. Then every visitor would share
// one per-IP bucket and the anti-spam limit would block the whole site, so such addresses are not used (D162).
import { isIP } from 'node:net';

export function isPublicIp(ip: string | null | undefined): boolean {
  if (!ip) return false;
  let a = ip.trim().toLowerCase();
  if (a.startsWith('::ffff:') && isIP(a.slice(7)) === 4) a = a.slice(7);
  const version = isIP(a);
  if (version === 4) {
    const [p = 0, q = 0] = a.split('.').map(Number);
    if (p === 0 || p === 10 || p === 127) return false;
    if (p === 172 && q >= 16 && q <= 31) return false;
    if (p === 192 && q === 168) return false;
    if (p === 169 && q === 254) return false; // link-local
    if (p === 100 && q >= 64 && q <= 127) return false; // carrier-grade NAT inside a provider (RFC 6598)
    return true;
  }
  if (version === 6) {
    if (a === '::' || a === '::1') return false;
    if (/^f[cd]/.test(a)) return false; // unique local fc00::/7
    if (/^fe[89ab]/.test(a)) return false; // link-local fe80::/10
    return true;
  }
  return false; // not an IP address, e.g. a socket path
}
