import { pageAllWaves } from '@/lib/parallel'
import { loadOrg, can } from '@/lib/auth'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { csvResponse } from '@/lib/csv'

export const maxDuration = 60

export async function GET(_req: Request, { params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params
  const ctx = await loadOrg(slug, `/o/${slug}/settlements/${id}`)
  if (!can(ctx, 'settlements.view')) return new Response('Forbidden', { status: 403 })
  const { sb, org } = ctx
  const { data: s } = await sb.from('settlements').select('*').eq('id', id).eq('org_id', org.id).maybeSingle()
  if (!s) return new Response('Not found', { status: 404 })
  const { data: d } = await sb.from('doctors').select('code,name').eq('id', s.doctor_id).maybeSingle()
  const { data: lines } = await sb.from('settlement_lines').select('line_id,pharmacy_id,gross,returns,collected,eligible').eq('settlement_id', id)
  const admin = supabaseAdmin()
  const info: Record<string, { invoice_ref: string; txn_date: string; doc_type: string }> = {}
  const ids = (lines ?? []).map(l => l.line_id)
  for (let i = 0; i < ids.length; i += 200) {
    const { data } = await admin.from('statement_lines').select('id,invoice_ref,txn_date,doc_type').in('id', ids.slice(i, i + 200))
    for (const l of data ?? []) info[l.id] = l
  }
  const { data: phs } = await pageAllWaves<any>((a, b) => sb.from('pharmacies').select('id,code,registered_name').eq('org_id', org.id).order('id').range(a, b)).then(data => ({ data }))
  const rows: unknown[][] = [
    ['Settlement', `${d?.name} (${d?.code})`, 'Period', `${s.period_start} to ${s.period_end}`, 'Status', s.status],
    ['Eligible business', s.eligible_business, 'Percentage', s.percentage, 'Entitlement', s.entitlement],
    ['Advances deducted', s.advances_applied, 'Other deductions', s.other_deductions, 'Payable', s.payable, s.currency],
    [],
    ['Date', 'Document', 'Type', 'Pharmacy code', 'Pharmacy', 'Invoiced', 'Returns / credit notes', 'Collected', 'Eligible'],
    ...(lines ?? []).map(l => {
      const i = info[l.line_id], p = phs?.find(x => x.id === l.pharmacy_id)
      return [i?.txn_date, i?.invoice_ref, i?.doc_type, p?.code, p?.registered_name, l.gross, l.returns, l.collected, l.eligible]
    }),
  ]
  await sb.rpc('log_event', { p_org: org.id, p_action: 'export', p_entity: 'settlements', p_entity_id: id, p_details: { format: 'csv' } })
  return csvResponse(`settlement-${d?.code ?? id.slice(0, 8)}-${s.period_start}.csv`, rows)
}
