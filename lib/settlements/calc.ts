// Pure settlement arithmetic. No database, no clock: the same inputs always give the same figures,
// which is what makes a settlement reproducible and auditable.

export type DocType = 'invoice' | 'credit_note' | 'return' | 'cancellation'
export type Base = 'gross' | 'net' | 'collections'
export type LineIn = { id: string; pharmacy_id: string; doc_type: DocType; value: number; collected_value: number | null }
export type RuleIn = { business_base: Base; credit_notes_deducted: boolean }
export type AdvanceIn = { id: string; balance: number; paid_on: string }

export type LineOut = { line_id: string; pharmacy_id: string; gross: number; returns: number; collected: number; eligible: number }
export type CalcResult = {
  lines: LineOut[]
  gross: number; returns: number; collected: number
  eligible_business: number
  percentage: number
  entitlement: number
  advances: { advance_id: string; amount: number }[]
  advances_applied: number
  other_deductions: number
  payable: number
  warnings: string[]
}

export const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100

export function lineFigures(l: LineIn, rule: RuleIn): LineOut {
  const isInvoice = l.doc_type === 'invoice'
  // Credit notes, returns and cancellations arrive as negative values.
  const gross = isInvoice ? l.value : 0
  const returns = isInvoice ? 0 : -l.value
  const collected = l.collected_value ?? 0
  let eligible: number
  if (rule.business_base === 'gross') eligible = gross
  else if (rule.business_base === 'collections') eligible = isInvoice ? collected : 0
  else eligible = rule.credit_notes_deducted ? l.value : gross
  return { line_id: l.id, pharmacy_id: l.pharmacy_id, gross: r2(gross), returns: r2(returns), collected: r2(collected), eligible: r2(eligible) }
}

export function calculate(input: {
  lines: LineIn[]; rule: RuleIn; percentage: number; advances: AdvanceIn[]; otherDeductions: number; maxPercentage?: number | null
}): CalcResult {
  const warnings: string[] = []
  const lines = input.lines.map(l => lineFigures(l, input.rule))
  const sum = (k: 'gross' | 'returns' | 'collected' | 'eligible') => r2(lines.reduce((a, l) => a + l[k], 0))
  let eligible = sum('eligible')
  if (eligible < 0) { warnings.push('Returns exceed sales in this period, so eligible business is taken as zero.'); eligible = 0 }
  if (input.maxPercentage && input.percentage > input.maxPercentage) {
    warnings.push(`Commitment ${input.percentage}% is above the ${input.maxPercentage}% cap in the country rule pack.`)
  }
  const entitlement = r2((eligible * input.percentage) / 100)
  // Advances: oldest first, never more than what is still owed, never more than each advance's balance.
  let remaining = entitlement
  const advances: { advance_id: string; amount: number }[] = []
  for (const a of [...input.advances].sort((x, y) => x.paid_on.localeCompare(y.paid_on))) {
    if (remaining <= 0) break
    const take = r2(Math.min(a.balance, remaining))
    if (take > 0) { advances.push({ advance_id: a.id, amount: take }); remaining = r2(remaining - take) }
  }
  const advances_applied = r2(advances.reduce((s, a) => s + a.amount, 0))
  const other = r2(input.otherDeductions)
  const payable = r2(entitlement - advances_applied - other)
  if (payable < 0) warnings.push('Deductions exceed the entitlement, so the payable amount is negative. Review adjustments before submitting.')
  return {
    lines, gross: sum('gross'), returns: sum('returns'), collected: sum('collected'),
    eligible_business: eligible, percentage: input.percentage, entitlement, advances, advances_applied, other_deductions: other, payable, warnings,
  }
}

/** First and last day of a calendar month, from "YYYY-MM". */
export function monthRange(ym: string): { start: string; end: string } | null {
  const m = /^(\d{4})-(\d{2})$/.exec(ym)
  if (!m) return null
  const y = Number(m[1]), mo = Number(m[2])
  if (mo < 1 || mo > 12) return null
  const last = new Date(Date.UTC(y, mo, 0)).getUTCDate()
  return { start: `${m[1]}-${m[2]}-01`, end: `${m[1]}-${m[2]}-${String(last).padStart(2, '0')}` }
}

/** Is a mapping valid on a given day? Both ends inclusive. */
export function mappingCovers(m: { valid_from: string; valid_to: string | null }, d: string): boolean {
  return m.valid_from <= d && (!m.valid_to || m.valid_to >= d)
}

export type MapIn = { doctor_id: string; pharmacy_id: string; product_id: string | null; valid_from: string; valid_to: string | null }

/** Does this doctor own a statement line? A mapping with a product covers only that product. When a chemist is shared, a product named on another doctor's mapping belongs to that doctor, unless this doctor also names it. */
export function ownsLine(doctorId: string, line: { pharmacy_id: string; product_id: string | null; txn_date: string }, maps: MapIn[]): boolean {
  const live = maps.filter(m => m.pharmacy_id === line.pharmacy_id && mappingCovers(m, line.txn_date))
  const mine = live.filter(m => m.doctor_id === doctorId)
  if (!mine.length) return false
  const named = mine.some(m => m.product_id !== null && m.product_id === line.product_id)
  if (named) return true
  const claimedByOther = line.product_id !== null && live.some(m => m.doctor_id !== doctorId && m.product_id === line.product_id)
  if (claimedByOther) return false
  return mine.some(m => m.product_id === null)
}
