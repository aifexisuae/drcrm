import { money } from '@/lib/format'

export type Plan = {
  id: string; org_id: string; version: number; plan_name: string; currency: string; effective_from: string; tax_pct: number
  platform_fee: number; doctors_included: number; doctor_rate: number; statements_included: number; statement_rate: number
  ai_markup_pct: number; usd_rate: number; setup_fee: number; trial_months: number; due_days: number; prorate: boolean
}
export type Usage = { doctors: number; statements: number; ai_usd: number; created_at: string }
export type Line = { label: string; quantity: string; rate: string; amount: number }
export type Adjustment = { amount: number; reason: string }

export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100
const n = (v: unknown) => Number(v) || 0

/** "2026-12" or "2026-12-01" to the first day of that month; anything else gives the fallback. */
export function monthStart(s: string | undefined | null, fallback: string): string {
  const m = /^(\d{4})-(0[1-9]|1[0-2])(-01)?$/.exec(s ?? '')
  return m ? `${m[1]}-${m[2]}-01` : fallback.slice(0, 7) + '-01'
}
export const monthName = (month: string) => new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(month))
export const lastDay = (month: string) => new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7), 0)).toISOString().slice(0, 10)

/** The newest version that has started by the end of the month. */
export function planFor(plans: Plan[], orgId: string, month: string): Plan | undefined {
  const end = lastDay(month)
  return plans.filter(p => p.org_id === orgId && p.effective_from <= end).sort((a, b) => b.version - a.version)[0]
}

/** Whole months from the month the organisation was created (India time) to the billed month. */
export function monthsSinceStart(createdAt: string, month: string) {
  const s = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(createdAt))
  return { index: (+month.slice(0, 4) - +s.slice(0, 4)) * 12 + (+month.slice(5, 7) - +s.slice(5, 7)), startDay: +s.slice(8, 10) }
}

export function computeBill(plan: Plan, usage: Usage, month: string, firstBill: boolean, adjustments: Adjustment[] = []) {
  const cur = plan.currency
  const lines: Line[] = []
  const { index, startDay } = monthsSinceStart(usage.created_at, month)
  const days = +lastDay(month).slice(8)
  const part = plan.prorate && index === 0 && startDay > 1 ? (days - startDay + 1) / days : 1
  lines.push({ label: 'Platform fee', quantity: part < 1 ? `${days - startDay + 1} of ${days} days` : '1 month', rate: money(plan.platform_fee, cur), amount: round2(n(plan.platform_fee) * part) })

  const per = (label: string, used: number, included: number, rate: number) => {
    const extra = Math.max(0, used - included)
    lines.push({ label, quantity: `${used}, first ${included} included`, rate: `${money(rate, cur)} × ${extra}`, amount: round2(extra * n(rate)) })
  }
  per('Active doctors', usage.doctors, plan.doctors_included, plan.doctor_rate)
  per('Statements processed', usage.statements, plan.statements_included, plan.statement_rate)

  const ai = n(usage.ai_usd)
  lines.push({
    label: 'AI usage on platform key', quantity: ai > 0 ? `USD ${ai.toFixed(2)}` : 'None',
    rate: ai > 0 ? `${money(plan.usd_rate, cur)} per USD, ${n(plan.ai_markup_pct)}% mark-up` : 'Pass-through',
    amount: round2(ai * n(plan.usd_rate) * (1 + n(plan.ai_markup_pct) / 100)),
  })

  if (index >= 0 && index < plan.trial_months) {
    const free = round2(lines.reduce((s, l) => s + l.amount, 0))
    if (free > 0) lines.push({ label: 'Free trial', quantity: `Month ${index + 1} of ${plan.trial_months}`, rate: '', amount: -free })
  }
  if (firstBill && n(plan.setup_fee) > 0) lines.push({ label: 'Setup fee', quantity: 'One time', rate: money(plan.setup_fee, cur), amount: round2(n(plan.setup_fee)) })

  const subtotal = round2([...lines, ...adjustments].reduce((s, l) => s + n(l.amount), 0))
  const tax = round2(Math.max(0, subtotal) * n(plan.tax_pct) / 100)
  return { lines, adjustments, subtotal, tax, total: round2(subtotal + tax), tax_pct: n(plan.tax_pct), currency: cur, ai_unpriced: ai > 0 && n(plan.usd_rate) === 0 }
}

export const COST_ITEMS = [
  { key: 'vercel_plan', group: 'hosting', label: 'Plan fee' },
  { key: 'vercel_usage', group: 'hosting', label: 'Usage above plan' },
  { key: 'db_plan', group: 'database', label: 'Plan fee' },
  { key: 'db_compute', group: 'database', label: 'Extra compute' },
  { key: 'db_other', group: 'database', label: 'Storage and data transfer above plan' },
] as const

/** Splits an amount by weight in whole paise, so the shares always add back to the total. No weight at all: equal shares. */
export function split(total: number, weights: number[]): number[] {
  if (!weights.length) return []
  const sum = weights.reduce((a, b) => a + b, 0)
  const w = sum > 0 ? weights : weights.map(() => 1)
  const all = w.reduce((a, b) => a + b, 0)
  let run = 0, given = 0
  return w.map(x => { run += x; const upto = Math.round(total * 100 * run / all); const share = upto - given; given = upto; return share / 100 })
}
