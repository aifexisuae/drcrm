import { timingSafeEqual } from 'node:crypto'
import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { processOutbox } from '@/lib/notify-outbox'
import { runApprovalReminders } from '@/lib/approvals/reminders'

export const dynamic = 'force-dynamic'

function authorised(req: Request) {
  const secret = process.env.CRON_SECRET
  if (!secret) return false
  const got = req.headers.get('authorization') ?? ''
  const want = `Bearer ${secret}`
  return got.length === want.length && timingSafeEqual(Buffer.from(got), Buffer.from(want))
}

/**
 * Daily job, called by Vercel Cron with `Authorization: Bearer $CRON_SECRET`: sends any pending notification emails, then the approval reminders
 * and escalations the organisation has switched on (Approval workflow > Approval emails).
 */
export async function GET(req: Request) {
  if (!authorised(req)) return new NextResponse('Unauthorized', { status: 401 })
  const admin = supabaseAdmin()
  await admin.rpc('purge_ai_call_text')  // old AI request notes and response excerpts are blanked after 30 days; a failure here must not stop the emails
  const r = await processOutbox(50)
  if (r.error) return NextResponse.json({ error: r.error }, { status: 500 })
  let reminders = { reminders: 0, escalations: 0 }
  try { reminders = await runApprovalReminders() } catch (e) { console.error('approval reminders', e) }
  return NextResponse.json({ ...r, ...reminders })
}
