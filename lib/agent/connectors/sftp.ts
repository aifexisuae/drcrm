import 'server-only'
import { lookup } from 'node:dns/promises'
import SftpClient from 'ssh2-sftp-client'
import { resolvePublic } from '../netguard'
import type { RemoteItem } from '../rules'
import { joinPath, uniqueName } from '../filing'
import { MAX_FETCH_BYTES, STATEMENT_EXT, type Connector, type Fetched, type Secret } from './types'

type Cfg = { host: string; port: number; user: string; directory: string; recursive: boolean; move_processed?: string; move_review?: string; month_folders?: boolean }

/** Lists statement files in an SFTP folder. Identity of a file: path + size + modified time (a replaced file is a new item). */
export async function sftpConnector(cfg: Cfg, secret: Secret): Promise<Connector> {
  const c = new SftpClient()
  const ip = await resolvePublic(cfg.host, h => lookup(h, { all: true }))
  await c.connect({
    host: ip, port: cfg.port, username: cfg.user, readyTimeout: 20_000,
    ...(secret.private_key ? { privateKey: secret.private_key, passphrase: secret.passphrase } : { password: secret.password }),
  })
  const destBase = (f: string) => (f.startsWith('/') ? f : joinPath(cfg.directory, f))
  // Folders files are moved into are never listed again, or a moved file would be picked up as a new one.
  const skip = [cfg.move_processed, cfg.move_review].filter((x): x is string => !!x).map(destBase)
  const walk = async (dir: string, depth: number, out: RemoteItem[]) => {
    for (const e of await c.list(dir)) {
      const full = (dir.endsWith('/') ? dir : dir + '/') + e.name
      if (e.type === 'd') { if (cfg.recursive && depth < 3 && !skip.some(p => full === p || full.startsWith(p + '/'))) await walk(full, depth + 1, out); continue }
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
    async move(item, folder, o) {
      const from = item.externalId.split(':')[1]
      const dir = joinPath(destBase(folder), cfg.month_folders ? o.month : '')
      await c.mkdir(dir, true)
      const taken = new Set((await c.list(dir)).map(e => e.name))
      const to = joinPath(dir, uniqueName(item.filename, taken))
      await c.rename(from, to)
      return to
    },
    async close() { await c.end().catch(() => undefined) },
  }
}
