import 'server-only'
import { createHash, randomUUID } from 'node:crypto'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { checkEvidence } from '@/lib/evidence-type'

export const BUCKET = 'statements'
export const MAX_EVIDENCE = 4 * 1024 * 1024

export async function ensureBucket() {
  const admin = supabaseAdmin()
  const { error } = await admin.storage.createBucket(BUCKET, { public: false })
  if (error && !/already exists|duplicate/i.test(error.message)) throw new Error('Storage is not available: ' + error.message)
  return admin
}

/** Stores a supporting document (adjustment evidence, payment acknowledgement) and returns its storage path. */
export async function storeEvidence(orgId: string, folder: string, file: File): Promise<string> {
  if (file.size === 0) throw new Error('The attached file is empty.')
  if (file.size > MAX_EVIDENCE) throw new Error('The attached file is larger than 4 MB.')
  const buf = Buffer.from(await file.arrayBuffer())
  const checked = checkEvidence(file.name, buf)
  if (!checked.ok) throw new Error(checked.problem)
  const sha = createHash('sha256').update(buf).digest('hex').slice(0, 12)
  const safe = file.name.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 80) || randomUUID()
  const path = `${orgId}/${folder}/${sha}-${safe}`
  const admin = await ensureBucket()
  const up = await admin.storage.from(BUCKET).upload(path, buf, { contentType: checked.contentType, upsert: true })
  if (up.error) throw new Error('Could not store the file: ' + up.error.message)
  return path
}
