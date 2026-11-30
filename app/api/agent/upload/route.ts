import { NextResponse } from 'next/server'
import { z } from 'zod'
import { supabaseServer } from '@/lib/supabase/server'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { aalOf } from '@/lib/auth'
import { ingestLocal } from '@/lib/agent/run'
import { MAX_BYTES } from '@/lib/statements/pipeline'
import { kindOf } from '@/lib/statements/read'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

const Choice = z.object({
  slug: z.string().min(1).max(80),
  distributor_id: z.union([z.string().uuid(), z.literal('')]).optional().transform(v => v || null),
})

/**
 * A statement picked on a person's own computer, handed to the import agent. The choices on the screen (the person's defaults, as confirmed or changed)
 * decide the distributor, type, period and how far the agent goes. Acts as the signed-in user for permission, and as the agent for the work.
 */
export async function POST(req: Request) {
  let fd: FormData
  try { fd = await req.formData() } catch { return NextResponse.json({ error: 'Could not read the upload.' }, { status: 400 }) }
  const raw: Record<string, string> = {}
  fd.forEach((v, k) => { if (typeof v === 'string') raw[k] = v })
  const p = Choice.safeParse(raw)
  const file = fd.get('file')
  if (!p.success) return NextResponse.json({ error: 'The upload could not be read. Try again.' }, { status: 400 })
  if (!(file instanceof File) || file.size === 0) return NextResponse.json({ error: 'Choose a file to upload.' }, { status: 400 })
  if (file.size > MAX_BYTES) return NextResponse.json({ error: 'That file is over 4 MB. Split it by month and upload the parts.' }, { status: 413 })
  if (kindOf(file.name) === 'unsupported') return NextResponse.json({ error: 'Upload a CSV, XLSX or PDF file.' }, { status: 400 })

  const sb = await supabaseServer()
  const { data: u } = await sb.auth.getUser()
  if (!u.user) return NextResponse.json({ error: 'Sign in again.' }, { status: 401 })
  const { data: org } = await sb.from('organizations').select('id,require_mfa').eq('slug', p.data.slug).maybeSingle()
  if (!org) return NextResponse.json({ error: 'Organisation not found.' }, { status: 404 })
  if (org.require_mfa && (await aalOf(sb)).current !== 'aal2') return NextResponse.json({ error: 'Confirm your second factor first.' }, { status: 403 })
  const { data: ok } = await sb.rpc('has_permission', { p_org: org.id, p_perm: 'statements.upload' })
  if (ok !== true) return NextResponse.json({ error: 'You do not have permission to upload statements.' }, { status: 403 })
  const admin = supabaseAdmin()
  if (p.data.distributor_id) {
    const { data: dist } = await admin.from('distributors').select('id').eq('id', p.data.distributor_id).eq('org_id', org.id).maybeSingle()
    if (!dist) return NextResponse.json({ error: 'That distributor is not in this organisation.' }, { status: 400 })
  }

  // Fixed on purpose: stock and sale, period from the file name then its text, and the agent goes all the way. The AI helps unless the organisation turned it off in Upload settings.
  const d = p.data
  const { data: loc } = await admin.from('agent_sources').select('config').eq('org_id', org.id).eq('type', 'local').limit(1).maybeSingle()
  const aiHelp = (loc?.config as { ai_help?: boolean } | null)?.ai_help !== false
  const o = await ingestLocal(admin, org.id, u.user.id, { filename: file.name.slice(0, 200), buf: Buffer.from(await file.arrayBuffer()), contentType: file.type }, {
    distributor_id: d.distributor_id, kind: 'stock_sale', value_basis: 'ptr', period_mode: 'from_filename', autonomy: 'extract', allow_ai: aiHelp,
  })
  return NextResponse.json({ status: o.status, reason: o.reason ?? null, fileId: o.fileId ?? null, itemId: o.itemId ?? null, sourceId: o.sourceId })
}
