import { createHash } from 'node:crypto'
import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { ingestUpload, type Source } from '@/lib/agent/run'
import { MAX_BYTES } from '@/lib/statements/pipeline'

export const dynamic = 'force-dynamic'
export const maxDuration = 120

/**
 * Upload endpoint of one "webhook" source. The secret token in the address is the credential (only its hash is stored).
 *   multipart/form-data with a `file` field (optional `sender`, `subject`), or the raw file as the body with `X-Filename: name.pdf`.
 * The file is handled by the source's rules exactly like a polled file.
 */
export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  if (!/^[A-Za-z0-9_-]{32,80}$/.test(token)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const admin = supabaseAdmin()
  const { data: sec } = await admin.from('agent_source_secrets').select('source_id').eq('webhook_token_hash', createHash('sha256').update(token).digest('hex')).maybeSingle()
  if (!sec) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const { data: src } = await admin.from('agent_sources').select('*').eq('id', sec.source_id).eq('type', 'webhook').maybeSingle()
  if (!src || !src.enabled) return NextResponse.json({ error: 'This upload address is switched off.' }, { status: 403 })

  const len = Number(req.headers.get('content-length') ?? 0)
  if (len > MAX_BYTES + 64 * 1024) return NextResponse.json({ error: 'File is over 4 MB.' }, { status: 413 })
  let filename = '', buf: Buffer | null = null, contentType: string | undefined, sender: string | null = req.headers.get('x-sender'), subject: string | null = req.headers.get('x-subject')
  const ct = req.headers.get('content-type') ?? ''
  try {
    if (ct.startsWith('multipart/form-data')) {
      const fd = await req.formData()
      const f = fd.get('file')
      if (f instanceof File) { filename = f.name; buf = Buffer.from(await f.arrayBuffer()); contentType = f.type }
      sender = (fd.get('sender') as string | null) ?? sender; subject = (fd.get('subject') as string | null) ?? subject
    } else {
      filename = decodeURIComponent(req.headers.get('x-filename') ?? '')
      buf = Buffer.from(await req.arrayBuffer()); contentType = ct || undefined
    }
  } catch { return NextResponse.json({ error: 'Could not read the upload.' }, { status: 400 }) }
  if (!buf || !buf.length || !filename) return NextResponse.json({ error: 'Send a file (multipart field "file", or the raw body with an X-Filename header).' }, { status: 400 })
  if (buf.length > MAX_BYTES) return NextResponse.json({ error: 'File is over 4 MB.' }, { status: 413 })
  const o = await ingestUpload(admin, src as Source, { filename: filename.slice(0, 200), buf, contentType, sender: sender?.slice(0, 200) ?? null, subject: subject?.slice(0, 300) ?? null })
  return NextResponse.json({ status: o.status, reason: o.reason ?? null }, { status: o.status === 'failed' ? 500 : 200 })
}
