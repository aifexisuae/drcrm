import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { pageAllWaves } from '@/lib/parallel'
import { salesTotals, emptyTotals, type Totals } from '@/lib/sales'

export type CockpitFigures = {
  expected: { total: number; received: number; processing: number; overdue: number; awaiting: number; failed: number } | null
  files: { uploaded: number; processing: number; extracted: number; needs_review: number; failed: number }
  netSales: number
  totals: Totals
  unmatched: { lines: number; value: number }
  exceptions: { open: number; critical: number }
  settlements: Record<string, { n: number; payable: number }>
  pending: { commitments: number; advances: number; mappings: number }
}
const head = { count: 'exact' as const, head: true }
const n = (v: unknown) => Number(v ?? 0)

/** Everything the cockpit shows for a period. Each part is read only if the person may see it; every query is for this organisation (and row security applies on top). */
export async function loadCockpit(sb: SupabaseClient, o: { org: string; cur: string; from: string; to: string; can: (p: string) => boolean }): Promise<CockpitFigures> {
  const { org, from, to } = o
  const stm = o.can('statements.view'), exc = o.can('exceptions.view'), set = o.can('settlements.view')
  const empty = Promise.resolve({ data: null, count: 0 } as { data: unknown; count: number | null })
  const [exp, files, report, totals, unmLines, openEx, crit, sett, com, adv, map] = await Promise.all([
    stm ? sb.from('expected_statement_status').select('state').eq('org_id', org).lte('period_start', to).gte('period_end', from) : empty,
    stm ? sb.from('statement_files').select('status').eq('org_id', org).lte('period_start', to).gte('period_end', from) : empty,
    stm ? sb.rpc('report_distributor_months', { p_org: org, p_from: from, p_to: to }) : empty,
    stm ? salesTotals(sb as never, { org, from, to }) : Promise.resolve(emptyTotals()),
    stm ? sb.from('statement_lines').select('id', head).eq('org_id', org).in('match_status', ['pending', 'exception']).gte('txn_date', from).lte('txn_date', to) : empty,
    exc ? sb.from('match_exceptions').select('id', head).eq('org_id', org).eq('status', 'open') : empty,
    exc ? sb.from('match_exceptions').select('id', head).eq('org_id', org).eq('status', 'open').in('kind', ['conflict', 'duplicate']) : empty,
    set ? pageAllWaves<{ status: string; payable: number | string | null; currency: string }>((a, b) => sb.from('settlements').select('status,payable,currency').eq('org_id', org).lte('period_start', to).gte('period_end', from).order('id').range(a, b)).then(data => ({ data })) : empty,
    o.can('commitments.approve') ? sb.from('commitments').select('id', head).eq('org_id', org).eq('status', 'pending') : empty,
    o.can('advances.approve') ? sb.from('advances').select('id', head).eq('org_id', org).eq('status', 'pending') : empty,
    o.can('mappings.approve') ? sb.from('doctor_pharmacy_map').select('id', head).eq('org_id', org).eq('status', 'proposed') : empty,
  ])
  const states = ((exp.data ?? []) as { state: string }[]).map(r => r.state).filter(s => s !== 'exempted')
  const cnt = (s: string) => states.filter(x => x === s).length
  const fs = ((files.data ?? []) as { status: string }[]).map(r => r.status)
  const fc = (s: string) => fs.filter(x => x === s).length
  const rep = (report.data ?? []) as { net: number | string; unmatched: number | string }[]
  const settlements: CockpitFigures['settlements'] = {}
  for (const r of (sett.data ?? []) as { status: string; payable: number | string | null; currency: string }[]) {
    const s = (settlements[r.status] ??= { n: 0, payable: 0 })
    s.n++
    if (String(r.currency).toUpperCase() === o.cur.toUpperCase()) s.payable += n(r.payable)
  }
  return {
    expected: states.length ? { total: states.length, received: cnt('received'), processing: cnt('processing'), overdue: cnt('overdue'), awaiting: cnt('awaiting'), failed: cnt('failed') } : null,
    files: { uploaded: fc('uploaded'), processing: fc('processing'), extracted: fc('extracted'), needs_review: fc('needs_review'), failed: fc('failed') },
    netSales: rep.reduce((s, r) => s + n(r.net), 0),
    totals: totals as Totals,
    unmatched: { lines: unmLines.count ?? 0, value: rep.reduce((s, r) => s + n(r.unmatched), 0) },
    exceptions: { open: openEx.count ?? 0, critical: crit.count ?? 0 },
    settlements,
    pending: { commitments: com.count ?? 0, advances: adv.count ?? 0, mappings: map.count ?? 0 },
  }
}
