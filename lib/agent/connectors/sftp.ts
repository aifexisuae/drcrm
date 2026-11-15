import 'server-only'
import { lookup } from 'node:dns/promises'
import SftpClient from 'ssh2-sftp-client'
import { resolvePublic } from '../netguard'
import type { RemoteItem } from '../rules'
import { MAX_FETCH_BYTES, STATEMENT_EXT, type Connector, type Fetched, type Secret } from './types'

type Cfg = { host: string; port: number; user: string; directory: string; recursive: boolean }

/** Lists statement files in an SFTP folder. Identity of a file: path + size + modified time (a replaced file is a new item). */
export async function sftpConnector(cfg: Cfg, secret: Secret): Promise<Connector> {
  const c = new SftpClient()
  const ip = await resolvePublic(cfg.host, h => lookup(h, { all: true }))
  await c.connect({
    host: ip, port: cfg.port, username: cfg.user, readyTimeout: 20_000,
    ...(secret.private_key ? { privateKey: secret.private_key, passphrase: secret.passphrase } : { password: secret.password }),
  })
  const walk = async (dir: string, depth: number, out: RemoteItem[]) => {
    for (const e of await c.list(dir)) {
      const full = (dir.endsWith('/') ? dir : dir + '/') + e.name
      if (e.type === 'd') { if (cfg.recursive && depth < 3) await walk(full, depth + 1, out); continue }
      if (e.type !== '-' || !STATEMENT_EXT.test(e.name)) continue
      out.push({ externalId: `sftp:${full}:${e.size}:${e.modifyTime}`, filename: e.name, size: e.size, receivedAt: new Date(e.modifyTime).toISOString(), folder: dir })
    }
  }
  return {
    async list(limit) {
      const out: RemoteItem[] = []
      await walk(cfg.directory, 0, out)
      return out.sort((a, b) => (b.receivedAt ?? '').localeCompare(a.receivedAt ?? '')).slice(0, limit * 3)
    },
    async fetch(item): Promise<Fetched> {
      const path = item.externalId.split(':')[1]
      const buf = (await c.get(path)) as Buffer
      if (buf.length > MAX_FETCH_BYTES) throw new Error('over 25 MB')
      return { buf }
    },
    async close() { await c.end().catch(() => undefined) },
  }
}
