import { loadOrg, can } from '@/lib/auth'
import { csvResponse } from '@/lib/csv'
import { defaultRange, loadReport } from '@/lib/reports'

export const maxDuration = 60
const D = /^\d{4}-\d{2}-\d{2}$/

export async function GET(req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  const ctx = await loadOrg(slug, `/o/${slug}/reports`)
  if (!can(ctx, 'reports.export')) return new Response('Forbidden', { status: 403 })
  const u = new URL(req.url)
  const def = defaultRange()
  const from = D.test(u.searchParams.get('from') ?? '') ? u.searchParams.get('from')! : def.from
  const to = D.test(u.searchParams.get('to') ?? '') ? u.searchParams.get('to')! : def.to
  const kind = u.searchParams.get('kind')
  const r = await loadReport(ctx, from, to)
  let rows: unknown[][]
  if (kind === 'doctors') rows = [['Doctor code', 'Doctor', 'Settlements', 'Eligible business', 'Entitlement', 'Advances deducted', 'Other deductions', 'Payable', 'Paid', 'In progress', 'Currency'], ...r.doctors.map(d => [d.code, d.name, d.settlements, d.eligible, d.entitlement, d.advances, d.other, d.payable, d.paid, d.inFlight, r.currency])]
  else if (kind === 'balances') rows = [['Doctor code', 'Doctor', 'Approved advances', 'Deducted', 'Remaining', 'Currency'], ...r.balances.map(b => [b.code, b.name, b.advanced, b.deducted, b.remaining, r.currency])]
  else if (kind === 'distributors' && r.distributors) rows = [['Month', 'Distributor', 'Lines', 'Invoiced', 'Returns', 'Net', 'Not matched', 'Currency'], ...r.distributors.map(d => [d.month, d.name, d.lines, d.invoiced, d.returns, d.net, d.unmatched, r.currency])]
  else return new Response('Unknown report', { status: 400 })
  await ctx.sb.rpc('log_event', { p_org: ctx.org.id, p_action: 'export', p_entity: 'reports', p_entity_id: kind, p_details: { from, to } })
  return csvResponse(`${kind}-${from}-to-${to}.csv`, rows)
}
