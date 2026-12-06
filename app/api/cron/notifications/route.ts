import { timingSafeEqual } from 'node:crypto'
import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { sendEmail } from '@/lib/notify'

export const dynamic = 'force-dynamic'
const MAX_ATTEMPTS = 5
const LEASE_SECONDS = 300   // a job claimed by a run that died is picked up again after this long

function authorised(req: Request) {
  const secret = process.env.CRON_SECRET
  if (!secret) return false
  const got = req.headers.get('authorization') ?? ''
  const want = `Bearer ${secret}`
  return got.length === want.length && timingSafeEqual(Buffer.from(got), Buffer.from(want))
}

/**
 * Sends pending email notifications. Called by Vercel Cron with `Authorization: Bearer $CRON_SECRET`.
 * Each job is claimed first (a lease), so two runs at once never take the same job. The provider gets a stable idempotency key per job, so an email that was
 * sent but whose status could not be saved is not sent a second time when the lease runs out and the job is picked up again.
 */
export async function GET(req: Request) {
  if (!authorised(req)) return new NextResponse('Unauthorized', { status: 401 })
  const admin = supabaseAdmin()
  await admin.rpc('purge_ai_call_text')  // old AI request notes and response excerpts are blanked after 30 days; a failure here must not stop the emails
  const { data: claimed, error } = await admin.rpc('claim_notification_outbox', { p_limit: 50, p_max_attempts: MAX_ATTEMPTS, p_lease_seconds: LEASE_SECONDS })
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  const jobs = (claimed ?? []) as { id: string; user_id: string; notification_id: string; attempts: number; claim_token: string }[]
  const ids = [...new Set(jobs.map(j => j.notification_id))]
  const { data: notes } = ids.length ? await admin.from('notifications').select('id,title,body,link,org:organizations(slug)').in('id', ids) : { data: [] }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const noteOf = new Map(((notes ?? []) as any[]).map(n => [n.id as string, n]))
  let sent = 0, failed = 0, uncertain = 0
  // A write that must not be lost: only the run that holds the claim may change the job, and a failed write is reported, never ignored.
  const finish = async (j: { id: string; claim_token: string }, patch: Record<string, unknown>) => {
    const { data, error: e } = await admin.from('notification_outbox').update(patch).eq('id', j.id).eq('claim_token', j.claim_token).select('id')
    return !e && (data?.length ?? 0) === 1
  }
  for (const j of jobs) {
    const n = noteOf.get(j.notification_id)
    const { data: prof } = await admin.from('profiles').select('email').eq('id', j.user_id).maybeSingle()
    if (!n || !prof?.email) { await finish(j, { status: 'failed', last_error: 'missing recipient', claimed_at: null }); failed++; continue }
    const url = n.link && n.org?.slug ? `\n\n${process.env.NEXT_PUBLIC_SITE_URL}/o/${n.org.slug}${n.link}` : ''
    const r = await sendEmail(prof.email, n.title, `${n.body ?? ''}${url}`, { idempotencyKey: `outbox-${j.id}` })
    if (r.ok) {
      const saved = await finish(j, { status: 'sent', sent_at: new Date().toISOString(), attempts: j.attempts + 1, claimed_at: null })
      if (saved) sent++
      else { uncertain++; console.error(`notification_outbox ${j.id}: email sent but its status could not be saved; the next run reuses the same idempotency key`) }
    } else {
      const attempts = j.attempts + 1
      await finish(j, { attempts, last_error: r.error, status: attempts >= MAX_ATTEMPTS ? 'failed' : 'pending', claimed_at: null })
      failed++
    }
  }
  return NextResponse.json({ sent, failed, uncertain })
}
