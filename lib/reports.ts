import { pageAllWaves } from '@/lib/parallel'
import 'server-only'
import type { OrgCtx } from './auth'
import { can } from './auth'

export type DoctorRow = {
  doctor_id: string; code: string; name: string; settlements: number
  eligible: number; entitlement: number; advances: number; other: number; payable: number; paid: number; inFlight: number
}
export type DistRow = { distributor_id: string; name: string; month: string; invoiced: number; returns: number; net: number; unmatched: number; floating: number; lines: number }
export type Balance = { doctor_id: string; name: string; code: string; advanced: number; deducted: number; remaining: number }
export type Report = {
  from: string; to: string; currency: string
  doctors: DoctorRow[]; distributors: DistRow[] | null; balances: Balance[]
  totals: { doctorsRegistered: number | null; pharmaciesMapped: number | null; eligible: number; entitlement: number; advancesDeducted: number; payable: number; paid: number }
  counts: { pendingVerification: number; pendingApproval: number; pendingPayment: number; onHold: number; paid: number; draft: number }
}

const n = (v: unknown) => Number(v ?? 0)
const r2 = (x: number) => Math.round(x * 100) / 100

async function pageAll<T>(q: (a: number, b: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await q(from, from + 999)
    if (error) throw new Error(error.message)
    out.push(...(data ?? []))
    if (!data || data.length < 1000) break
  }
  return out
}

export function defaultRange(): { from: string; to: string } {
  const d = new Date()
  const y = d.getUTCFullYear()
  return { from: `${y}-01-01`, to: `${y}-12-31` }
}

/** Everything is read through the signed-in user's row-level security, so ASMs and MRs only ever see their own doctors. */
export async function loadReport(ctx: OrgCtx, from: string, to: string, withDistributors = true): Promise<Report> {
  const { sb, org } = ctx
  const cur = org.reporting_currency as string
  const head = { count: 'exact' as const, head: true }
  const [{ data: docs }, sets, advs, apps, regs, maps] = await Promise.all([
    pageAllWaves<any>((a, b) => sb.from('doctors').select('id,code,name').eq('org_id', org.id).order('name').order('id').range(a, b)).then(data => ({ data })),
    pageAllWaves<any>((a, b) => sb.from('settlements').select('doctor_id,status,eligible_business,entitlement,advances_applied,other_deductions,payable').eq('org_id', org.id).neq('status', 'void').gte('period_start', from).lte('period_end', to).order('id').range(a, b)).then(data => ({ data })),
    pageAllWaves<any>((a, b) => sb.from('advances').select('id,doctor_id,amount').eq('org_id', org.id).eq('status', 'approved').order('id').range(a, b)).then(data => ({ data })),
    pageAllWaves<any>((a, b) => sb.from('advance_applications').select('advance_id,amount').eq('org_id', org.id).order('id').range(a, b)).then(data => ({ data })),
    can(ctx, 'doctors.view') ? sb.from('doctors').select('id', head).eq('org_id', org.id).eq('active', true) : Promise.resolve({ count: null }),
    can(ctx, 'pharmacies.view') ? pageAllWaves<any>((a, b) => sb.from('doctor_pharmacy_map').select('pharmacy_id').eq('org_id', org.id).eq('status', 'approved').order('id').range(a, b)).then(data => ({ data })) : Promise.resolve({ data: null }),
  ])
  const byDoc: Record<string, DoctorRow> = {}
  const counts = { pendingVerification: 0, pendingApproval: 0, pendingPayment: 0, onHold: 0, paid: 0, draft: 0 }
  const totals = { doctorsRegistered: (regs as { count: number | null }).count, pharmaciesMapped: (maps as { data: { pharmacy_id: string }[] | null }).data ? new Set((maps as { data: { pharmacy_id: string }[] }).data.map(x => x.pharmacy_id)).size : null, eligible: 0, entitlement: 0, advancesDeducted: 0, payable: 0, paid: 0 }
  for (const s of sets.data ?? []) {
    const d = docs?.find(x => x.id === s.doctor_id)
    const row = (byDoc[s.doctor_id] ??= { doctor_id: s.doctor_id, code: d?.code ?? '', name: d?.name ?? s.doctor_id.slice(0, 8), settlements: 0, eligible: 0, entitlement: 0, advances: 0, other: 0, payable: 0, paid: 0, inFlight: 0 })
    row.settlements++; row.eligible += n(s.eligible_business); row.entitlement += n(s.entitlement); row.advances += n(s.advances_applied); row.other += n(s.other_deductions); row.payable += n(s.payable)
    if (s.status === 'paid') row.paid += n(s.payable); else row.inFlight += n(s.payable)
    totals.eligible += n(s.eligible_business); totals.entitlement += n(s.entitlement); totals.advancesDeducted += n(s.advances_applied); totals.payable += n(s.payable)
    if (s.status === 'paid') { totals.paid += n(s.payable); counts.paid++ }
    else if (s.status === 'pending_verification') counts.pendingVerification++
    else if (s.status === 'verified') counts.pendingApproval++
    else if (s.status === 'approved') counts.pendingPayment++
    else if (s.status === 'on_hold') counts.onHold++
    else if (s.status === 'draft') counts.draft++
  }
  const doctors = Object.values(byDoc).map(r => ({ ...r, eligible: r2(r.eligible), entitlement: r2(r.entitlement), advances: r2(r.advances), other: r2(r.other), payable: r2(r.payable), paid: r2(r.paid), inFlight: r2(r.inFlight) })).sort((a, b) => b.eligible - a.eligible)
  for (const k of ['eligible', 'entitlement', 'advancesDeducted', 'payable', 'paid'] as const) totals[k] = r2(totals[k])

  // Advance balance per doctor, over all time (an advance is a running balance, not a period figure).
  const used: Record<string, number> = {}
  for (const a of apps.data ?? []) used[a.advance_id] = (used[a.advance_id] ?? 0) + n(a.amount)
  const bal: Record<string, Balance> = {}
  for (const a of advs.data ?? []) {
    const d = docs?.find(x => x.id === a.doctor_id)
    const b = (bal[a.doctor_id] ??= { doctor_id: a.doctor_id, name: d?.name ?? '', code: d?.code ?? '', advanced: 0, deducted: 0, remaining: 0 })
    b.advanced += n(a.amount); b.deducted += used[a.id] ?? 0
  }
  const balances = Object.values(bal).map(b => ({ ...b, advanced: r2(b.advanced), deducted: r2(b.deducted), remaining: r2(b.advanced - b.deducted) })).sort((a, b) => b.remaining - a.remaining)

  // Distributor business by month (needs statements.view).
  let distributors: DistRow[] | null = null
  if (withDistributors && can(ctx, 'statements.view')) {
    const [lines, { data: dist }] = await Promise.all([
      pageAll<{ distributor_id: string; txn_date: string; doc_type: string; value: string; match_status: string }>((a, b) =>
        sb.from('statement_lines').select('distributor_id,txn_date,doc_type,value,match_status').eq('org_id', org.id).gte('txn_date', from).lte('txn_date', to).order('id').range(a, b)),
      sb.from('distributors').select('id,name').eq('org_id', org.id),
    ])
    const m: Record<string, DistRow> = {}
    for (const l of lines) {
      const month = l.txn_date.slice(0, 7), key = l.distributor_id + month
      const r = (m[key] ??= { distributor_id: l.distributor_id, name: dist?.find(d => d.id === l.distributor_id)?.name ?? '', month, invoiced: 0, returns: 0, net: 0, unmatched: 0, floating: 0, lines: 0 })
      r.lines++
      if (l.doc_type === 'invoice') r.invoiced += n(l.value); else r.returns += -n(l.value)
      r.net += n(l.value)
      if (l.match_status === 'floating') r.floating += n(l.value)
      else if (l.match_status !== 'matched') r.unmatched += n(l.value)
    }
    distributors = Object.values(m).map(r => ({ ...r, invoiced: r2(r.invoiced), returns: r2(r.returns), net: r2(r.net), unmatched: r2(r.unmatched), floating: r2(r.floating) })).sort((a, b) => a.month.localeCompare(b.month) || a.name.localeCompare(b.name))
  }
  return { from, to, currency: cur, doctors, distributors, balances, totals, counts }
}
