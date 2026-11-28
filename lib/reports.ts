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

export function defaultRange(): { from: string; to: string } {
  const y = new Date().getUTCFullYear()
  return { from: `${y}-01-01`, to: `${y}-12-31` }
}

/** Everything is read through the signed-in user's row-level security, so ASMs and MRs only ever see their own doctors. */
export async function loadReport(ctx: OrgCtx, from: string, to: string, withDistributors = true): Promise<Report> {
  const { sb, org } = ctx
  const cur = org.reporting_currency as string
  const head = { count: 'exact' as const, head: true }
  const wantDist = withDistributors && can(ctx, 'statements.view')
  // The database adds everything up; only the finished figures travel (see migration 28).
  const [grp, balRows, dist, regs, mapped] = await Promise.all([
    sb.rpc('report_settlement_groups', { p_org: org.id, p_from: from, p_to: to }),
    sb.rpc('report_advance_balances', { p_org: org.id }),
    wantDist ? sb.rpc('report_distributor_months', { p_org: org.id, p_from: from, p_to: to }) : Promise.resolve({ data: null, error: null }),
    can(ctx, 'doctors.view') ? sb.from('doctors').select('id', head).eq('org_id', org.id).eq('active', true) : Promise.resolve({ count: null }),
    can(ctx, 'pharmacies.view') ? sb.rpc('report_mapped_pharmacies', { p_org: org.id }) : Promise.resolve({ data: null, error: null }),
  ])
  for (const r of [grp, balRows, dist, mapped]) if (r.error) throw new Error(r.error.message)
  const byDoc: Record<string, DoctorRow> = {}
  const counts = { pendingVerification: 0, pendingApproval: 0, pendingPayment: 0, onHold: 0, paid: 0, draft: 0 }
  const totals = { doctorsRegistered: (regs as { count: number | null }).count, pharmaciesMapped: mapped.data === null ? null : Number(mapped.data), eligible: 0, entitlement: 0, advancesDeducted: 0, payable: 0, paid: 0 }
  for (const s of (grp.data ?? []) as any[]) {   // eslint-disable-line @typescript-eslint/no-explicit-any
    const cnt = n(s.n)
    const row = (byDoc[s.doctor_id] ??= { doctor_id: s.doctor_id, code: s.code ?? '', name: s.name || String(s.doctor_id).slice(0, 8), settlements: 0, eligible: 0, entitlement: 0, advances: 0, other: 0, payable: 0, paid: 0, inFlight: 0 })
    row.settlements += cnt; row.eligible += n(s.eligible); row.entitlement += n(s.entitlement); row.advances += n(s.advances); row.other += n(s.other); row.payable += n(s.payable)
    if (s.status === 'paid') row.paid += n(s.payable); else row.inFlight += n(s.payable)
    totals.eligible += n(s.eligible); totals.entitlement += n(s.entitlement); totals.advancesDeducted += n(s.advances); totals.payable += n(s.payable)
    if (s.status === 'paid') { totals.paid += n(s.payable); counts.paid += cnt }
    else if (s.status === 'pending_verification') counts.pendingVerification += cnt
    else if (s.status === 'verified') counts.pendingApproval += cnt
    else if (s.status === 'approved') counts.pendingPayment += cnt
    else if (s.status === 'on_hold') counts.onHold += cnt
    else if (s.status === 'draft') counts.draft += cnt
  }
  const doctors = Object.values(byDoc).map(r => ({ ...r, eligible: r2(r.eligible), entitlement: r2(r.entitlement), advances: r2(r.advances), other: r2(r.other), payable: r2(r.payable), paid: r2(r.paid), inFlight: r2(r.inFlight) })).sort((a, b) => b.eligible - a.eligible)
  for (const k of ['eligible', 'entitlement', 'advancesDeducted', 'payable', 'paid'] as const) totals[k] = r2(totals[k])

  // Advance balance per doctor, over all time (an advance is a running balance, not a period figure).
  const balances = ((balRows.data ?? []) as any[]).filter(b => n(b.advanced) > 0).map(b => ({ doctor_id: b.doctor_id as string, name: (b.name ?? '') as string, code: (b.code ?? '') as string, advanced: r2(n(b.advanced)), deducted: r2(n(b.deducted)), remaining: r2(n(b.advanced) - n(b.deducted)) })).sort((a, b) => b.remaining - a.remaining)   // eslint-disable-line @typescript-eslint/no-explicit-any

  // Distributor business by month (needs statements.view).
  const distributors: DistRow[] | null = dist.data === null ? null : (dist.data as any[]).map(r => ({ distributor_id: r.distributor_id, name: r.name ?? '', month: r.month, invoiced: r2(n(r.invoiced)), returns: r2(n(r.returns)), net: r2(n(r.net)), unmatched: r2(n(r.unmatched)), floating: r2(n(r.floating)), lines: n(r.lines) })).sort((a, b) => a.month.localeCompare(b.month) || a.name.localeCompare(b.name))   // eslint-disable-line @typescript-eslint/no-explicit-any
  return { from, to, currency: cur, doctors, distributors, balances, totals, counts }
}
