import { NextResponse } from 'next/server'
import { supabaseServer } from '@/lib/supabase/server'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { aalOf } from '@/lib/auth'

export const dynamic = 'force-dynamic'

const STALE_MS = 6 * 60_000  // the longest run is capped well under this; a file silent for longer was cut off by the host

type Ev = { id: number; stage: string; state: string; message: string | null; data: unknown; created_at: string }

/**
 * A run the host cut off (time limit) never writes its own ending, so the screen would say "working" for ever.
 * When a file has had no news for several minutes, close it here: the stage that was running fails and the result says why.
 */
async function closeIfStale(admin: ReturnType<typeof supabaseAdmin>, item: { id: string; status: string }, events: Ev[]): Promise<Ev[]> {
  if (!events.length || events.some(e => e.stage === 'result')) return events
  const last = events[events.length - 1]
  if (Date.now() - new Date(last.created_at).getTime() < STALE_MS) return events
  const running = [...events].reverse().find(e => e.state === 'running')
  const why = 'No progress for several minutes. The server stopped this run (time limit). Nothing was lost: try again, with the statement type set to Stock and sale for a stock-and-sale PDF, or upload an Excel / CSV copy.'
  const { data: row } = await admin.from('agent_items').select('org_id,source_id').eq('id', item.id).maybeSingle()
  if (!row) return events
  const base = { org_id: row.org_id, source_id: row.source_id, item_id: item.id }
  const rows = [
    ...(running ? [{ ...base, stage: running.stage, state: 'fail', message: 'Timed out', data: {} }] : []),
    { ...base, stage: 'result', state: 'fail', message: why, data: { status: 'failed' } },
  ]
  await Promise.resolve(admin.from('agent_items').update({ status: 'failed', reason: why }).eq('id', item.id).in('status', ['staged', 'read'])).then(() => null, () => null)
  const { data: ins } = await admin.from('agent_item_events').insert(rows).select('id,stage,state,message,data,created_at')
  return [...events, ...((ins ?? []) as Ev[])]
}

/**
 * Live process view of the import agent: the latest files of one source and the stage events of one of them.
 * Acts as the signed-in user, so row level security decides who may read it (agent.view).
 */
export async function GET(req: Request) {
  const url = new URL(req.url)
  const source = url.searchParams.get('source') ?? ''
  const wanted = url.searchParams.get('item') ?? ''
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
  if (!uuid.test(source) || (wanted && !uuid.test(wanted))) return NextResponse.json({ error: 'Bad request' }, { status: 400 })
  const sb = await supabaseServer()
  const { data: u } = await sb.auth.getUser()
  if (!u.user) return NextResponse.json({ error: 'Sign in again' }, { status: 401 })
  // Uploads people make from their own computer are shown to the person who made them (statements.upload is enough), and only theirs.
  const admin = supabaseAdmin()
  const { data: src } = await admin.from('agent_sources').select('type,org_id').eq('id', source).maybeSingle()
  if (src?.type === 'local') {
    const { data: ok } = await sb.rpc('has_permission', { p_org: src.org_id, p_perm: 'statements.upload' })
    if (ok !== true) return NextResponse.json({ items: [], item: null, events: [] })
    // Same rule as the upload endpoint: when the organisation requires a second factor, a first-factor session sees nothing.
    const { data: o } = await admin.from('organizations').select('require_mfa').eq('id', src.org_id).maybeSingle()
    if (o?.require_mfa && (await aalOf(sb)).current !== 'aal2') return NextResponse.json({ error: 'Confirm your second factor first.' }, { status: 403 })
    const { data: mine } = await admin.from('agent_items').select('id,filename,status,updated_at').eq('source_id', source).eq('sender', `user:${u.user.id}`).order('updated_at', { ascending: false }).limit(8)
    const chosen = (mine ?? []).find(i => i.id === wanted) ?? (mine ?? [])[0]
    if (!chosen) return NextResponse.json({ items: [], item: null, events: [] })
    const { data: ev } = await admin.from('agent_item_events').select('id,stage,state,message,data,created_at').eq('item_id', chosen.id).order('id', { ascending: true }).limit(200)
    return NextResponse.json({ items: mine ?? [], item: chosen.id, events: await closeIfStale(admin, chosen, (ev ?? []) as Ev[]) })
  }
  const { data: items } = await sb.from('agent_items').select('id,filename,status,updated_at').eq('source_id', source).order('updated_at', { ascending: false }).limit(8)
  const pick = (items ?? []).find(i => i.id === wanted) ?? (items ?? [])[0]
  if (!pick) return NextResponse.json({ items: [], item: null, events: [] })
  const { data: events } = await sb.from('agent_item_events').select('id,stage,state,message,data,created_at').eq('item_id', pick.id).order('id', { ascending: true }).limit(200)
  return NextResponse.json({ items: items ?? [], item: pick.id, events: await closeIfStale(admin, pick, (events ?? []) as Ev[]) })
}
