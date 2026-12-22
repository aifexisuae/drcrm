import type { SupabaseClient } from '@supabase/supabase-js'
import { today } from '@/lib/format'
import { computeBill, monthStart, planFor, type Adjustment, type Line, type Plan, type Usage } from './calc'

export type OrgUsage = Usage & { org_id: string; name: string; status: string; currency: string; country: string }
export type Bill = {
  id: string; org_id: string; month: string; status: 'draft' | 'finalised' | 'paid'; plan_id: string; currency: string
  doctors: number; statements: number; ai_usd: number; lines: Line[]; adjustments: Adjustment[]; tax_pct: number
  subtotal: number; tax: number; total: number; calculated_at: string; due_date: string | null; paid_ref: string | null
}

export const billMonth = (s?: string | null) => monthStart(s, today())

export async function loadBilling(sb: SupabaseClient, month: string) {
  const [u, p, b] = await Promise.all([
    sb.rpc('platform_billing_usage', { p_month: month }),
    sb.rpc('platform_plans'),
    sb.rpc('platform_bills_list'),
  ])
  const error = u.error ?? p.error ?? b.error
  if (error) throw new Error(error.message)
  const all = (b.data ?? []) as Bill[]
  return { orgs: (u.data ?? []) as OrgUsage[], plans: (p.data ?? []) as Plan[], all, bills: all.filter(x => x.month === month) }
}

/** Recalculates one organisation's draft. Returns a reason when there is nothing to calculate. */
export async function calculate(sb: SupabaseClient, data: Awaited<ReturnType<typeof loadBilling>>, orgId: string, month: string, adjustments?: Adjustment[]): Promise<string | null> {
  const org = data.orgs.find(o => o.org_id === orgId)
  if (!org) return 'Unknown organisation'
  const existing = data.bills.find(b => b.org_id === orgId)
  if (existing && existing.status !== 'draft') return 'Already finalised'
  if (month > billMonth()) return 'That month has not started'
  if (org.status !== 'active' && !existing) return 'Organisation is suspended'
  const plan = planFor(data.plans, orgId, month)
  if (!plan) return 'No price plan for this month'
  const firstBill = !data.all.some(b => b.org_id === orgId && b.month < month)
  const c = computeBill(plan, org, month, firstBill, adjustments ?? existing?.adjustments ?? [])
  if (c.ai_unpriced) return 'AI was used on your key: set the USD rate in the price plan'
  if (c.subtotal < 0) return 'The discount is larger than the bill'
  const { error } = await sb.rpc('platform_save_bill', {
    p_org: orgId, p_month: month,
    p: { plan_id: plan.id, currency: c.currency, doctors: org.doctors, statements: org.statements, ai_usd: org.ai_usd, lines: c.lines, adjustments: c.adjustments, tax_pct: c.tax_pct, subtotal: c.subtotal, tax: c.tax, total: c.total },
  })
  return error ? error.message : null
}
