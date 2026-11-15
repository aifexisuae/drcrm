import { timingSafeEqual } from 'node:crypto'
import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { runDue } from '@/lib/agent/run'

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
  return NextResponse.json(await runDue(supabaseAdmin()))
}
