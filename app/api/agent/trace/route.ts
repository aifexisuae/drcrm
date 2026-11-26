import { NextResponse } from 'next/server'
import { supabaseServer } from '@/lib/supabase/server'
import { supabaseAdmin } from '@/lib/supabase/admin'

export const dynamic = 'force-dynamic'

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
    const { data: mine } = await admin.from('agent_items').select('id,filename,status,updated_at').eq('source_id', source).eq('sender', `user:${u.user.id}`).order('updated_at', { ascending: false }).limit(8)
    const chosen = (mine ?? []).find(i => i.id === wanted) ?? (mine ?? [])[0]
    if (!chosen) return NextResponse.json({ items: [], item: null, events: [] })
    const { data: ev } = await admin.from('agent_item_events').select('id,stage,state,message,data,created_at').eq('item_id', chosen.id).order('id', { ascending: true }).limit(200)
    return NextResponse.json({ items: mine ?? [], item: chosen.id, events: ev ?? [] })
  }
  const { data: items } = await sb.from('agent_items').select('id,filename,status,updated_at').eq('source_id', source).order('updated_at', { ascending: false }).limit(8)
  const pick = (items ?? []).find(i => i.id === wanted) ?? (items ?? [])[0]
  if (!pick) return NextResponse.json({ items: [], item: null, events: [] })
  const { data: events } = await sb.from('agent_item_events').select('id,stage,state,message,data,created_at').eq('item_id', pick.id).order('id', { ascending: true }).limit(200)
  return NextResponse.json({ items: items ?? [], item: pick.id, events: events ?? [] })
}
