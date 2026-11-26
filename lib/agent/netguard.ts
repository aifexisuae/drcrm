// A source's host name is typed by an organisation administrator and then contacted from our servers. It must never be a way to reach
// our own network or a cloud metadata address. Addresses are checked after the name is resolved, and the connection is made to the checked address.
import { isIP } from 'node:net'

/** True only for addresses on the public internet. */
export function isPublicAddress(ip: string): boolean {
  const v = isIP(ip)
  if (v === 4) {
    const [a, b] = ip.split('.').map(Number)
    if (a === 0 || a === 10 || a === 127) return false
    if (a === 100 && b >= 64 && b <= 127) return false           // carrier-grade NAT
    if (a === 169 && b === 254) return false                      // link-local, cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return false
    if (a === 192 && (b === 168 || (b === 0 && ip.startsWith('192.0.0.')))) return false
    if (a === 198 && (b === 18 || b === 19)) return false
    if (a >= 224) return false                                    // multicast, reserved, broadcast
    return true
  }
  if (v === 6) {
    const s = ip.toLowerCase()
    if (s === '::' || s === '::1') return false
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(s)
    if (mapped) return isPublicAddress(mapped[1])
    // IPv4 hidden inside an IPv6 address (hex form ::ffff:7f00:1, NAT64 64:ff9b::/96, 6to4 2002::/16): judge the IPv4 it carries.
    const hex = /^(?:::ffff:|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(s)
    if (hex) { const n = (parseInt(hex[1], 16) << 16) | parseInt(hex[2], 16); return isPublicAddress([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.')) }
    const to4 = /^2002:([0-9a-f]{1,4}):([0-9a-f]{1,4}):/.exec(s)
    if (to4) { const n = (parseInt(to4[1], 16) << 16) | parseInt(to4[2], 16); return isPublicAddress([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.')) }
    if (/^64:ff9b:/.test(s)) return false
    if (/^f[cd]/.test(s)) return false                            // unique local
    if (/^fe[89ab]/.test(s)) return false                         // link-local
    if (/^ff/.test(s)) return false                               // multicast
    return true
  }
  return false
}

export const isBlockedName = (host: string) => /^(localhost|.*\.local|.*\.internal|.*\.localhost)$/i.test(host)

/** Resolves a host name and returns an address that is safe to connect to, or throws. */
export async function resolvePublic(host: string, lookup: (h: string) => Promise<{ address: string }[]>): Promise<string> {
  if (isBlockedName(host)) throw new Error('That host name is not allowed.')
  if (isIP(host)) { if (!isPublicAddress(host)) throw new Error('That address is on a private network and is not allowed.'); return host }
  const all = await lookup(host)
  if (!all.length) throw new Error(`Could not find the server “${host}”.`)
  if (all.some(a => !isPublicAddress(a.address))) throw new Error(`“${host}” points to a private network address and is not allowed.`)
  return all[0].address
}
