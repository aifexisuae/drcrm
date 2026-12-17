import 'server-only'
import { lookup } from 'node:dns/promises'
import { ImapFlow } from 'imapflow'
import { resolvePublic } from '../netguard'
import { simpleParser } from 'mailparser'
import type { RemoteItem } from '../rules'
import { MAX_FETCH_BYTES, STATEMENT_EXT, type Connector, type Fetched, type Secret } from './types'

type Cfg = { host: string; port: number; user: string; mailbox: string; secure: boolean; lookback_days: number; mark_seen: boolean; today_only?: boolean; timezone?: string; move_processed?: string; move_review?: string }

/** Reads statement attachments from a mailbox. Identity of an attachment: mailbox + UID validity + UID + attachment part. */
export async function imapConnector(cfg: Cfg, secret: Secret): Promise<Connector> {
  const ip = await resolvePublic(cfg.host, h => lookup(h, { all: true }))
  const client = new ImapFlow({
    host: ip, port: cfg.port, secure: cfg.secure, auth: { user: cfg.user, pass: secret.password ?? '' }, tls: { servername: cfg.host },
    logger: false, socketTimeout: 30_000, greetingTimeout: 15_000, connectionTimeout: 15_000,
  })
  await client.connect()
  const lock = await client.getMailboxLock(cfg.mailbox)
  const validity = String(client.mailbox && typeof client.mailbox === 'object' ? client.mailbox.uidValidity : '0')
  const uidOf = (it: RemoteItem) => Number(it.externalId.split(':')[2])

  const self: Connector = {
    async list(limit) {
      // Today only (the default): the IMAP search works in whole days, so ask for yesterday onward and then keep only mail whose received date,
      // in the configured time zone, is today. Otherwise look back the configured number of days.
      const todayOnly = cfg.today_only !== false
      const tz = cfg.timezone || 'Asia/Kolkata'
      const dayOf = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(d)
      const today = dayOf(new Date())
      const since = new Date(Date.now() - (todayOnly ? 2 : cfg.lookback_days) * 86_400_000)
      const out: RemoteItem[] = []
      let inWindow = 0, todayCount = 0, withFile = 0
      const uids = (await client.search({ since })) || []
      for (const uid of uids.slice(-200).reverse()) {
        if (out.length >= limit * 3) break
        const msg = await client.fetchOne(String(uid), { envelope: true, bodyStructure: true, internalDate: true }, { uid: true })
        if (!msg) continue
        inWindow++
        if (todayOnly && (!msg.internalDate || dayOf(new Date(msg.internalDate)) !== today)) continue
        todayCount++
        const from = msg.envelope?.from?.[0]
        const sender = from ? `${from.name ?? ''} <${from.address ?? ''}>`.trim() : null
        const walk = (node: any, path: string[] = []): void => {   // eslint-disable-line @typescript-eslint/no-explicit-any
          if (!node) return
          if (node.childNodes?.length) { node.childNodes.forEach((c: any) => walk(c, path)); return }   // eslint-disable-line @typescript-eslint/no-explicit-any
          const name: string | undefined = node.dispositionParameters?.filename ?? node.parameters?.name
          if (!name || !STATEMENT_EXT.test(name) || !node.part) return
          out.push({ externalId: `imap:${validity}:${uid}:${node.part}`, filename: name, size: node.size ?? null, receivedAt: (msg.internalDate ? new Date(msg.internalDate) : null)?.toISOString() ?? null, sender, subject: msg.envelope?.subject ?? null, folder: cfg.mailbox })
        }
        const before = out.length
        walk(msg.bodyStructure)
        if (out.length > before) withFile++
      }
      self.diag = `Mailbox ${cfg.mailbox}: ${(uids as number[]).length} message(s) in the date window, ${inWindow} read, ${todayOnly ? todayCount + ' received today (' + tz + '), ' : ''}${withFile} with a csv/xlsx/pdf attachment.`
      return out
    },
    async fetch(item): Promise<Fetched> {
      const part = item.externalId.split(':')[3]
      const { content, meta } = await client.download(String(uidOf(item)), part, { uid: true, maxBytes: MAX_FETCH_BYTES + 1 })
      if (!content) throw new Error('The attachment could not be found in the message.')
      const chunks: Buffer[] = []
      let n = 0
      for await (const c of content) { n += c.length; if (n > MAX_FETCH_BYTES) throw new Error('over 25 MB'); chunks.push(Buffer.from(c)) }
      return { buf: Buffer.concat(chunks), contentType: meta?.contentType }
    },
    groupKey: it => it.externalId.split(':').slice(0, 3).join(':'),
    async move(item, folder) {
      const uid = String(uidOf(item))
      try { await client.messageMove(uid, folder, { uid: true }) } catch {
        await client.mailboxCreate(folder).catch(() => undefined)      // the folder may not exist yet
        await client.messageMove(uid, folder, { uid: true })
      }
      return `mailbox folder ${folder}`
    },
    async done(item) { if (cfg.mark_seen) await client.messageFlagsAdd(String(uidOf(item)), ['\\Seen'], { uid: true }) },
    async close() { lock.release(); await client.logout().catch(() => undefined) },
  }
  return self
}

// kept so a message body can be parsed in a test or a later feature without another dependency
export { simpleParser }
