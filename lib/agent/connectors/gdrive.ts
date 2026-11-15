import 'server-only'
import { createSign } from 'node:crypto'
import type { RemoteItem } from '../rules'
import { MAX_FETCH_BYTES, STATEMENT_EXT, type Connector, type Fetched, type Secret } from './types'

type Cfg = { folder_id: string }
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')

/** A Google Drive folder shared with a service account (read-only). No sign-in screen: the folder owner shares the folder with the account's e-mail address. */
export async function gdriveConnector(cfg: Cfg, secret: Secret): Promise<Connector> {
  let sa: { client_email: string; private_key: string }
  try { sa = JSON.parse(secret.service_account_json ?? '') } catch { throw new Error('The service account key is not valid JSON.') }
  if (!sa.client_email || !sa.private_key) throw new Error('The service account key is missing client_email or private_key.')
  const now = Math.floor(Date.now() / 1000)
  const head = b64({ alg: 'RS256', typ: 'JWT' })
  const claim = b64({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/drive.readonly', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3000 })
  const sig = createSign('RSA-SHA256').update(`${head}.${claim}`).sign(sa.private_key).toString('base64url')
  const tok = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${head}.${claim}.${sig}` }) })
  if (!tok.ok) throw new Error(`Google sign-in failed (${tok.status}). Check the service account key.`)
  const { access_token } = (await tok.json()) as { access_token: string }
  const auth = { authorization: `Bearer ${access_token}` }

  return {
    async list(limit) {
      const q = encodeURIComponent(`'${cfg.folder_id}' in parents and trashed = false and mimeType != 'application/vnd.google-apps.folder'`)
      const r = await fetch(`https://www.googleapis.com/drive/v3/files?q=${q}&orderBy=modifiedTime desc&pageSize=${Math.min(100, limit * 3)}&fields=files(id,name,size,modifiedTime,md5Checksum)&supportsAllDrives=true&includeItemsFromAllDrives=true`, { headers: auth })
      if (!r.ok) throw new Error(`Google Drive refused the folder (${r.status}). Share the folder with the service account.`)
      const { files } = (await r.json()) as { files: { id: string; name: string; size?: string; modifiedTime: string; md5Checksum?: string }[] }
      return files.filter(f => STATEMENT_EXT.test(f.name)).map<RemoteItem>(f => ({ externalId: `gdrive:${f.id}:${f.md5Checksum ?? f.modifiedTime}`, filename: f.name, size: f.size ? Number(f.size) : null, receivedAt: f.modifiedTime, folder: cfg.folder_id }))
    },
    async fetch(item): Promise<Fetched> {
      const id = item.externalId.split(':')[1]
      const r = await fetch(`https://www.googleapis.com/drive/v3/files/${id}?alt=media&supportsAllDrives=true`, { headers: auth })
      if (!r.ok) throw new Error(`Could not download the file (${r.status}).`)
      const buf = Buffer.from(await r.arrayBuffer())
      if (buf.length > MAX_FETCH_BYTES) throw new Error('over 25 MB')
      return { buf, contentType: r.headers.get('content-type') ?? undefined }
    },
    async close() { /* nothing to release */ },
  }
}
