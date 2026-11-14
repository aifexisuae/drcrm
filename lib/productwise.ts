import 'server-only'
import type { OrgCtx } from './auth'
import { supabaseAdmin } from './supabase/admin'
import { mappingCovers } from './settlements/calc'
import { aggregateProductWise, monthOf, type PwLine } from './statements/productwise'

export type ProductWise = {
  from: string; to: string; hasData: boolean
  rows: ReturnType<typeof aggregateProductWise>['rows']; totals: ReturnType<typeof aggregateProductWise>['totals']
  products: Record<string, { code: string; name: string; pack: string | null }>; pharmacies: Record<string, string>; distributors: Record<string, string>
}

/** The caller must already have checked settlements.view and that the doctor is visible to them (the doctor was loaded through row-level security). */
export async function loadProductWise(ctx: OrgCtx, doctorId: string, from?: string, to?: string): Promise<ProductWise> {
  const admin = supabaseAdmin()
  const { org } = ctx
  const empty: ProductWise = { from: from ?? '', to: to ?? '', hasData: false, rows: [], totals: { sale: 0, free: 0, ptr: 0, nrv: 0, value: 0 }, products: {}, pharmacies: {}, distributors: {} }
  const { data: maps } = await admin.from('doctor_pharmacy_map').select('pharmacy_id,valid_from,valid_to').eq('org_id', org.id).eq('doctor_id', doctorId).eq('status', 'approved')
  if (!maps?.length) return empty
  const pids = [...new Set(maps.map(m => m.pharmacy_id as string))]
  if (!from || !to) {
    // Default to the latest month that has product-wise data for this doctor's chemists.
    const { data: last } = await admin.from('statement_lines').select('txn_date').eq('org_id', org.id).eq('match_status', 'matched').in('pharmacy_id', pids).not('product_id', 'is', null).order('txn_date', { ascending: false }).limit(1)
    if (!last?.length) return empty
    ;({ from, to } = monthOf(last[0].txn_date as string))
  }
  const lines: (PwLine & { txn_date: string })[] = []
  for (let a = 0; ; a += 1000) {
    const { data, error } = await admin.from('statement_lines').select('product_id,pharmacy_id,distributor_id,quantity,free_quantity,ptr_value,nrv_value,value,txn_date')
      .eq('org_id', org.id).eq('match_status', 'matched').in('pharmacy_id', pids).not('product_id', 'is', null).gte('txn_date', from).lte('txn_date', to).order('id').range(a, a + 999)
    if (error) throw new Error(error.message)
    lines.push(...((data ?? []) as (PwLine & { txn_date: string })[]))
    if (!data || data.length < 1000) break
  }
  const mine = lines.filter(l => maps.some(m => m.pharmacy_id === l.pharmacy_id && mappingCovers(m as { valid_from: string; valid_to: string | null }, l.txn_date)))
  const { rows, totals } = aggregateProductWise(mine)
  const [{ data: prods }, { data: phs }, { data: dists }] = await Promise.all([
    admin.from('products').select('id,code,name,pack').eq('org_id', org.id).in('id', [...new Set(rows.map(r => r.product_id))].slice(0, 1000)),
    admin.from('pharmacies').select('id,registered_name').eq('org_id', org.id).in('id', pids),
    admin.from('distributors').select('id,name').eq('org_id', org.id),
  ])
  return {
    from, to, hasData: rows.length > 0, rows, totals,
    products: Object.fromEntries((prods ?? []).map(p => [p.id, { code: p.code, name: p.name, pack: p.pack }])),
    pharmacies: Object.fromEntries((phs ?? []).map(p => [p.id, p.registered_name])),
    distributors: Object.fromEntries((dists ?? []).map(d => [d.id, d.name])),
  }
}
