'use server'
import { z } from 'zod'
import { requirePlatformAdmin, back } from '@/lib/auth'
import { billMonth, calculate, loadBilling } from '@/lib/billing/data'

const uuid = z.string().uuid()
const at = (orgId: string, month: string) => `/admin/billing/${uuid.parse(orgId)}?month=${month.slice(0, 7)}`

export async function calculateAll(month: string) {
  const { sb } = await requirePlatformAdmin()
  const m = billMonth(month)
  const data = await loadBilling(sb, m)
  let done = 0
  const skipped: string[] = []
  for (const o of data.orgs) {
    if (data.bills.some(b => b.org_id === o.org_id && b.status !== 'draft')) continue
    const why = await calculate(sb, data, o.org_id, m)
    if (why) skipped.push(`${o.name}: ${why}`); else done++
  }
  back(`/admin/billing?month=${m.slice(0, 7)}`, skipped.length && !done ? 'error' : 'ok', `${done} bill(s) calculated.` + (skipped.length ? ` Skipped: ${skipped.join('; ')}` : ''))
}

export async function recalculate(orgId: string, month: string) {
  const { sb } = await requirePlatformAdmin()
  const m = billMonth(month), path = at(orgId, m)
  const why = await calculate(sb, await loadBilling(sb, m), orgId, m)
  if (why) back(path, 'error', why)
  back(path, 'ok', 'Bill calculated.')
}

export async function addAdjustment(orgId: string, month: string, formData: FormData) {
  const { sb } = await requirePlatformAdmin()
  const m = billMonth(month), path = at(orgId, m)
  const p = z.object({ amount: z.coerce.number().finite().min(-1e9).max(1e9).refine(v => v !== 0), reason: z.string().trim().min(3).max(120) }).safeParse(Object.fromEntries(formData))
  if (!p.success) back(path, 'error', 'Enter an amount (not zero) and a reason.')
  const data = await loadBilling(sb, m)
  const bill = data.bills.find(b => b.org_id === orgId)
  if (!bill) back(path, 'error', 'Calculate the bill first.')
  const why = await calculate(sb, data, orgId, m, [...bill.adjustments, p.data])
  if (why) back(path, 'error', why)
  back(path, 'ok', 'Adjustment added.')
}

export async function removeAdjustment(orgId: string, month: string, index: number) {
  const { sb } = await requirePlatformAdmin()
  const m = billMonth(month), path = at(orgId, m)
  const data = await loadBilling(sb, m)
  const bill = data.bills.find(b => b.org_id === orgId)
  if (!bill) back(path, 'error', 'No bill.')
  const why = await calculate(sb, data, orgId, m, bill.adjustments.filter((_, i) => i !== index))
  if (why) back(path, 'error', why)
  back(path, 'ok', 'Adjustment removed.')
}

export async function setStatus(orgId: string, month: string, billId: string, status: 'finalised' | 'paid', formData: FormData) {
  const { sb } = await requirePlatformAdmin()
  const path = at(orgId, billMonth(month))
  const { error } = await sb.rpc('platform_set_bill_status', { p_id: uuid.parse(billId), p_status: status, p_ref: String(formData.get('ref') ?? '').trim() || null })
  if (error) back(path, 'error', error.message)
  back(path, 'ok', status === 'paid' ? 'Marked as paid.' : 'Bill finalised.')
}

const money = z.coerce.number().finite().min(0).max(1e10)
const whole = z.coerce.number().int().min(0).max(1e7)
const planSchema = z.object({
  plan_name: z.string().trim().min(2).max(80), currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/), effective_from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  tax_pct: money.max(100), platform_fee: money, doctors_included: whole, doctor_rate: money, statements_included: whole, statement_rate: money,
  ai_markup_pct: money.max(1000), usd_rate: money, setup_fee: money, trial_months: whole.max(24), due_days: whole.max(180), prorate: z.enum(['yes', 'no']).transform(v => v === 'yes'),
})

export async function savePlan(orgId: string, formData: FormData) {
  const { sb } = await requirePlatformAdmin()
  const path = `/admin/billing/${uuid.parse(orgId)}/plan`
  const p = planSchema.safeParse(Object.fromEntries(formData))
  if (!p.success) back(path, 'error', 'Check these fields: ' + p.error.issues.map(i => i.path.join('.').replaceAll('_', ' ')).join(', '))
  const { error } = await sb.rpc('platform_save_plan', { p_org: orgId, p: p.data })
  if (error) back(path, 'error', error.message)
  back(path, 'ok', 'Saved as a new version. Finalised bills are unchanged; recalculate drafts to apply it.')
}

export async function saveCosts(month: string, formData: FormData) {
  const { sb } = await requirePlatformAdmin()
  const m = billMonth(month), path = `/admin/costs?month=${m.slice(0, 7)}`
  const p = z.object({ vercel_plan: money, vercel_usage: money, db_plan: money, db_compute: money, db_other: money, USD: money, AED: money }).safeParse(Object.fromEntries(formData))
  if (!p.success) back(path, 'error', 'Enter numbers of zero or more.')
  const { USD, AED, ...items } = p.data
  const { error } = await sb.rpc('platform_save_cost', { p_month: m, p_items: items, p_rates: { USD, AED } })
  if (error) back(path, 'error', error.message)
  back(path, 'ok', 'Month saved.')
}
