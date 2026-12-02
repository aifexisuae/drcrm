import { timingSafeEqual } from 'node:crypto'
import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { runDue } from '@/lib/agent/run'
import { reapStale, type AttemptDb } from '@/lib/statements/attempt'
import { supabaseStore } from '@/lib/agents/store'
import { runDueCases } from '@/lib/agents/runner'
import { aiDecide } from '@/lib/agents/decide'
import { listAgents } from '@/lib/agents/registry'
import { bootAgents } from '@/lib/agents/boot'
import { openFollowupCases } from '@/lib/agents/followup/trigger'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

function authorised(req: Request) {
  const secret = process.env.CRON_SECRET
  if (!secret) return false
  const got = req.headers.get('authorization') ?? ''
  const want = `Bearer ${secret}`
  return got.length === want.length && timingSafeEqual(Buffer.from(got), Buffer.from(want))
}

/** Scheduler tick for the import agent. Called by Vercel Cron with `Authorization: Bearer $CRON_SECRET`; runs every enabled source that is due. */
export async function GET(req: Request) {
  if (!authorised(req)) return new NextResponse('Unauthorized', { status: 401 })
  const admin = supabaseAdmin()
  // Imports the host cut off (no heartbeat for 10 minutes) are closed here, so no statement stays "processing" for ever.
  const closed = await reapStale(admin as unknown as AttemptDb, null).catch(() => 0)
  // Expected statements for the new period, for every organisation with a reporting calendar.
  const expected = await Promise.resolve(admin.rpc('generate_expected_all')).then(r => Number(r.data ?? 0)).catch(() => 0)
  // Reminders and escalation for statements that have not arrived.
  const reminders = await Promise.resolve(admin.rpc('run_statement_reminders')).then(r => Number(r.data ?? 0)).catch(() => 0)
  await Promise.resolve(admin.rpc('throttle_cleanup')).catch(() => null)
  const imported = await runDue(admin)
  // Autonomous agent cases that are due. Nothing runs unless an agent is registered and switched on for an organisation; any failure here never affects the work above.
  bootAgents()
  await openFollowupCases(admin)
  const agentCases = listAgents().length
    ? await runDueCases({ store: supabaseStore(admin), db: admin, decideFor: c => aiDecide(c.org_id, c.opened_by) }, { limit: 3, budgetMs: 100_000 }).catch(() => ({ ran: 0, busy: 0 }))
    : { ran: 0, busy: 0 }
  return NextResponse.json({ ...imported, staleAttemptsClosed: closed, expectedStatementsCreated: expected, remindersSent: reminders, agentCasesRun: agentCases.ran })
}
