import 'server-only'
import { after } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { sendEmail } from '@/lib/notify'

const MAX_ATTEMPTS = 5
const LEASE_SECONDS = 300   // a job claimed by a run that died is picked up again after this long
export const APPROVAL_TYPES = ['settlement.pending_verification', 'settlement.verified', 'settlement.approved', 'approval.requested']
const siteUrl = () => (process.env.NEXT_PUBLIC_SITE_URL ?? '').replace(/\/$/, '')

/**
 * Sends pending email notifications. Each job is claimed first (a lease), so two runs at once never take the same job. The provider gets a stable
 * idempotency key per job, so an email that was sent but whose status could not be saved is not sent a second time.
 * Approval emails get a button that opens the Approval inbox.
 */
export async function processOutbox(limit = 50): Promise<{ sent: number; failed: number; uncertain: number; error?: string }> {
  const admin = supabaseAdmin()
  const { data: claimed, error } = await admin.rpc('claim_notification_outbox', { p_limit: limit, p_max_attempts: MAX_ATTEMPTS, p_lease_seconds: LEASE_SECONDS })
  if (error) return { sent: 0, failed: 0, uncertain: 0, error: error.message }
  const jobs = (claimed ?? []) as { id: string; user_id: string; notification_id: string; attempts: number; claim_token: string }[]
  const ids = [...new Set(jobs.map(j => j.notification_id))]
  const { data: notes } = ids.length ? await admin.from('notifications').select('id,type,title,body,link,org:organizations(slug,name)').in('id', ids) : { data: [] }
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
    const { data: prof } = await admin.from('profiles').select('email,full_name').eq('id', j.user_id).maybeSingle()
    if (!n || !prof?.email) { await finish(j, { status: 'failed', last_error: 'missing recipient', claimed_at: null }); failed++; continue }
    const url = n.link && n.org?.slug ? `${siteUrl()}/o/${n.org.slug}${n.link}` : ''
    const approval = APPROVAL_TYPES.includes(n.type)
    const hello = approval ? `Hi${prof.full_name ? ' ' + String(prof.full_name).split(' ')[0] : ''},\n\n` : ''
    const foot = approval ? '\n\nYou get this email because this is waiting for you. You can switch approval emails off under My settings.' : ''
    const r = await sendEmail(prof.email, n.title, `${hello}${n.body ?? ''}${foot}`, {
      idempotencyKey: `outbox-${j.id}`, fromName: n.org?.name,
      ...(approval && url ? { button: { label: 'Open in Approval inbox', url } } : {}),
      ...(!approval && url ? {} : {}),
    })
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
  return { sent, failed, uncertain }
}

/** Call at the start of a server action that may create something waiting for approval: the emails go out right after the response, not at the next daily run. */
export function flushSoon() {
  try { after(async () => { try { await processOutbox(25) } catch (e) { console.error('flushSoon', e) } }) } catch { /* outside a request: the daily job sends them */ }
}
