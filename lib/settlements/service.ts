import 'server-only'
import type { OrgCtx } from '@/lib/auth'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { calculate, ownsLine, type MapIn, type LineIn, type CalcResult } from './calc'

type Opts = { doctorId: string; start: string; end: string; settlementId?: string }
export type Built = { calc: CalcResult; currency: string; ruleId: string; commitmentId: string; notes: string[] }

async function pageAll<T>(q: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await q(from, from + 999)
    if (error) throw new Error(error.message)
    out.push(...(data ?? []))
    if (!data || data.length < 1000) break
  }
  return out
}

/** Works out the figures for a doctor and period from approved data only. Throws an Error with a plain-language message when something blocks it. */
export async function buildSettlement(ctx: OrgCtx, o: Opts): Promise<Built> {
  const { sb, org } = ctx
  const admin = supabaseAdmin()
  const notes: string[] = []
  if (o.end < o.start) throw new Error('The period end cannot be before the start.')

  const { data: doc } = await sb.from('doctors').select('id,name,country,active,cleared_till').eq('id', o.doctorId).eq('org_id', org.id).maybeSingle()
  if (!doc) throw new Error('Doctor not found, or outside your scope.')
  if (!doc.active) throw new Error('This doctor is inactive.')
  if (doc.cleared_till && o.start <= doc.cleared_till) throw new Error(`Business up to ${doc.cleared_till} is already cleared for this doctor. Choose a period that starts after that date.`)

  // Inputs the calculator may not be allowed to browse (rules, packs, advances) are read with the service client; the caller already holds settlements.calculate and can see the doctor.
  const { data: rule } = await admin.from('rule_versions').select('id,version,business_base,credit_notes_deducted').eq('org_id', org.id).eq('status', 'active').maybeSingle()
  if (!rule) throw new Error('There is no active business rule. Approve one under Business rules first.')

  const { data: coms } = await sb.from('commitments').select('id,percentage,start_date,end_date,version').eq('org_id', org.id).eq('doctor_id', doc.id).eq('status', 'approved')
  const overlap = (coms ?? []).filter(c => c.start_date <= o.end && (!c.end_date || c.end_date >= o.start))
  if (!overlap.length) throw new Error('This doctor has no approved commitment covering the period.')
  if (overlap.length > 1) throw new Error('More than one commitment version applies inside this period. Calculate each part separately so every part uses a single percentage.')
  const com = overlap[0]
  if (com.start_date > o.start || (com.end_date && com.end_date < o.end)) {
    throw new Error(`The approved commitment (v${com.version}) covers ${com.start_date} to ${com.end_date ?? 'open'}, which does not cover the whole period. Choose a period inside it.`)
  }

  const { data: pack } = await admin.from('country_rule_packs').select('config').eq('org_id', org.id).eq('country', doc.country).eq('status', 'approved').maybeSingle()
  if (!pack) notes.push(`No approved compliance rule pack for ${doc.country} yet. You can calculate and verify, but approval for payment will be blocked until one is approved.`)
  const maxPct = (pack?.config as { max_percentage?: number } | null)?.max_percentage ?? null

  const { data: maps } = await sb.from('doctor_pharmacy_map').select('doctor_id,pharmacy_id,product_id,valid_from,valid_to').eq('org_id', org.id).eq('doctor_id', doc.id).eq('status', 'approved')
  if (!maps?.length) throw new Error('This doctor has no approved pharmacy mapping. Approve mappings on the Pharmacies screen.')
  const pharmacyIds = [...new Set(maps.map(m => m.pharmacy_id as string))]

  // Lines attributable to this doctor: matched, in period, pharmacy mapped on that day.
  // Other doctors' approved mappings on the same pharmacies decide who owns a product when a chemist is shared.
  const others = await pageAll<MapIn>((a, b) => admin.from('doctor_pharmacy_map').select('doctor_id,pharmacy_id,product_id,valid_from,valid_to')
    .eq('org_id', org.id).eq('status', 'approved').neq('doctor_id', doc.id).not('product_id', 'is', null).in('pharmacy_id', pharmacyIds).order('id').range(a, b))
  const allMaps: MapIn[] = [...(maps as MapIn[]), ...others]
  const raw = await pageAll<{ id: string; pharmacy_id: string; product_id: string | null; doc_type: LineIn['doc_type']; value: string; collected_value: string | null; txn_date: string; currency: string }>(
    (a, b) => admin.from('statement_lines').select('id,pharmacy_id,product_id,doc_type,value,collected_value,txn_date,currency')
      .eq('org_id', org.id).eq('match_status', 'matched').in('pharmacy_id', pharmacyIds).gte('txn_date', o.start).lte('txn_date', o.end).order('id').range(a, b))
  const mapped = raw.filter(l => ownsLine(doc.id, l, allMaps))
  if (mapped.length < raw.length) notes.push(`${raw.length - mapped.length} line(s) were left out because the pharmacy (or the product at that pharmacy) was not mapped to this doctor on the transaction date.`)

  // A statement line can feed only one settlement.
  const ids = mapped.map(l => l.id)
  const taken = new Set<string>()
  for (let i = 0; i < ids.length; i += 200) {
    const { data } = await admin.from('settlement_lines').select('line_id,settlement_id').eq('org_id', org.id).in('line_id', ids.slice(i, i + 200))
    for (const t of data ?? []) if (t.settlement_id !== o.settlementId) taken.add(t.line_id)
  }
  const free = mapped.filter(l => !taken.has(l.id))
  if (taken.size) notes.push(`${taken.size} line(s) already belong to another settlement (for example a pharmacy shared between doctors) and were skipped.`)
  if (!free.length) throw new Error('No eligible business found: no matched statement lines for this doctor’s approved pharmacies in this period.')

  const currencies = [...new Set(free.map(l => l.currency))]
  if (currencies.length > 1) throw new Error(`Statement lines are in more than one currency (${currencies.join(', ')}). Settlements need a single currency.`)
  const currency = currencies[0]

  const { count: openEx } = await admin.from('statement_lines').select('id', { count: 'exact', head: true }).eq('org_id', org.id).in('match_status', ['exception', 'pending']).gte('txn_date', o.start).lte('txn_date', o.end)
  if (openEx) notes.push(`${openEx} statement line(s) in this period are still unresolved in the exception queue. They are not counted. Resolve them first if they may belong to this doctor.`)

  // Advances: approved, same currency, with an unused balance (excluding what this draft itself already holds).
  const { data: advs } = await admin.from('advances').select('id,amount,paid_on,currency').eq('org_id', org.id).eq('doctor_id', doc.id).eq('status', 'approved')
  const advIds = (advs ?? []).map(a => a.id)
  const used: Record<string, number> = {}
  if (advIds.length) {
    const { data: apps } = await admin.from('advance_applications').select('advance_id,amount,settlement_id').eq('org_id', org.id).in('advance_id', advIds)
    for (const a of apps ?? []) if (a.settlement_id !== o.settlementId) used[a.advance_id] = (used[a.advance_id] ?? 0) + Number(a.amount)
  }
  const advances = (advs ?? []).filter(a => a.currency === currency)
    .map(a => ({ id: a.id as string, paid_on: a.paid_on as string, balance: Math.round((Number(a.amount) - (used[a.id] ?? 0)) * 100) / 100 }))
    .filter(a => a.balance > 0)

  let other = 0
  if (o.settlementId) {
    const { data: adj } = await admin.from('manual_adjustments').select('amount').eq('settlement_id', o.settlementId).eq('status', 'approved')
    other = (adj ?? []).reduce((s, a) => s + Number(a.amount), 0)
  }

  const calc = calculate({
    lines: free.map(l => ({ id: l.id, pharmacy_id: l.pharmacy_id, doc_type: l.doc_type, value: Number(l.value), collected_value: l.collected_value == null ? null : Number(l.collected_value) })),
    rule: { business_base: rule.business_base, credit_notes_deducted: rule.credit_notes_deducted },
    percentage: Number(com.percentage), advances, otherDeductions: other, maxPercentage: maxPct,
  })
  return { calc, currency, ruleId: rule.id, commitmentId: com.id, notes: [...notes, ...calc.warnings] }
}

/** Writes a calculation to the database as the signed-in user, so row-level security and the state machine still apply. */
export async function saveSettlement(ctx: OrgCtx, o: Opts, b: Built): Promise<string> {
  const { sb, org } = ctx
  const c = b.calc
  const figs = {
    rule_version_id: b.ruleId, commitment_id: b.commitmentId, currency: b.currency, percentage: c.percentage,
    eligible_business: c.eligible_business, entitlement: c.entitlement, advances_applied: c.advances_applied,
    other_deductions: c.other_deductions, payable: c.payable,
  }
  let id = o.settlementId
  if (id) {
    await sb.from('advance_applications').delete().eq('settlement_id', id).eq('org_id', org.id)
    await sb.from('settlement_lines').delete().eq('settlement_id', id).eq('org_id', org.id)
    const { error } = await sb.from('settlements').update(figs).eq('id', id).eq('org_id', org.id).eq('status', 'draft')
    if (error) throw new Error(error.message)
  } else {
    const { data, error } = await sb.from('settlements').insert({ org_id: org.id, doctor_id: o.doctorId, period_start: o.start, period_end: o.end, ...figs }).select('id').single()
    if (error) throw new Error(error.message)
    id = data.id as string
  }
  for (let i = 0; i < c.lines.length; i += 500) {
    const chunk = c.lines.slice(i, i + 500).map(l => ({ org_id: org.id, settlement_id: id, ...l }))
    const { error } = await sb.from('settlement_lines').insert(chunk)
    if (error) throw new Error(error.message)
  }
  if (c.advances.length) {
    const { error } = await sb.from('advance_applications').insert(c.advances.map(a => ({ org_id: org.id, settlement_id: id, ...a })))
    if (error) throw new Error(error.message)
  }
  return id!
}
