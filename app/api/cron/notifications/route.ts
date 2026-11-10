import { timingSafeEqual } from 'node:crypto'
import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { sendEmail } from '@/lib/notify'

export const dynamic = 'force-dynamic'
const MAX_ATTEMPTS = 5

function authorised(req: Request) {
  const secret = process.env.CRON_SECRET
  if (!secret) return false
  const got = req.headers.get('authorization') ?? ''
  const want = `Bearer ${secret}`
  return got.length === want.length && timingSafeEqual(Buffer.from(got), Buffer.from(want))
}

/** Sends pending email notifications. Called by Vercel Cron with `Authorization: Bearer $CRON_SECRET`. */
export async function GET(req: Request) {
  if (!authorised(req)) return new NextResponse('Unauthorized', { status: 401 })
  const admin = supabaseAdmin()
  const { data: jobs, error } = await admin.from('notification_outbox')
    .select('id,user_id,attempts,notification:notifications(title,body,link,org:organizations(slug))')
    .eq('status', 'pending').lt('attempts', MAX_ATTEMPTS).order('created_at').limit(50)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  let sent = 0, failed = 0
  for (const j of jobs ?? []) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const n = (j as any).notification
    const { data: prof } = await admin.from('profiles').select('email').eq('id', j.user_id).maybeSingle()
    if (!n || !prof?.email) { await admin.from('notification_outbox').update({ status: 'failed', last_error: 'missing recipient' }).eq('id', j.id); failed++; continue }
    const url = n.link && n.org?.slug ? `\n\n${process.env.NEXT_PUBLIC_SITE_URL}/o/${n.org.slug}${n.link}` : ''
    const r = await sendEmail(prof.email, n.title, `${n.body ?? ''}${url}`)
    if (r.ok) { await admin.from('notification_outbox').update({ status: 'sent', sent_at: new Date().toISOString(), attempts: j.attempts + 1 }).eq('id', j.id); sent++ }
    else { const attempts = j.attempts + 1; await admin.from('notification_outbox').update({ attempts, last_error: r.error, status: attempts >= MAX_ATTEMPTS ? 'failed' : 'pending' }).eq('id', j.id); failed++ }
  }
  return NextResponse.json({ sent, failed })
}
