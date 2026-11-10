import 'server-only'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

function key(): Buffer {
  const b64 = process.env.APP_ENCRYPTION_KEY
  if (!b64) throw new Error('APP_ENCRYPTION_KEY is not configured')
  const k = Buffer.from(b64, 'base64')
  if (k.length !== 32) throw new Error('APP_ENCRYPTION_KEY must be 32 bytes, base64 encoded')
  return k
}

/** AES-256-GCM. Output format: v1.<iv>.<tag>.<ciphertext> (base64url). */
export function encryptSecret(plain: string): string {
  const iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', key(), iv)
  const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()])
  return ['v1', iv.toString('base64url'), c.getAuthTag().toString('base64url'), ct.toString('base64url')].join('.')
}

export function decryptSecret(blob: string): string {
  const [v, iv, tag, ct] = blob.split('.')
  if (v !== 'v1') throw new Error('unsupported secret format')
  const d = createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64url'))
  d.setAuthTag(Buffer.from(tag, 'base64url'))
  return Buffer.concat([d.update(Buffer.from(ct, 'base64url')), d.final()]).toString('utf8')
}
