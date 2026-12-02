// Payout Review agent: parsing and comparisons with no framework or database imports. The figures themselves always come from the settlement calculator.
import { createHash } from 'node:crypto'

export type Subject = { doctorId: string; start: string; end: string }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DATE = /^\d{4}-\d{2}-\d{2}$/
export const subjectId = (s: Subject) => `${s.doctorId}|${s.start}|${s.end}`
export function parseSubject(id: string): Subject | null {
  const [doctorId, start, end, extra] = String(id).split('|')
  if (extra !== undefined || !UUID.test(doctorId ?? '') || !DATE.test(start ?? '') || !DATE.test(end ?? '') || end < start) return null
  return { doctorId, start, end }
}

export type Figures = {
  currency: string; ruleId: string; commitmentId: string; percentage: number
  eligible_business: number; entitlement: number; advances_applied: number; other_deductions: number; payable: number
  lineCount: number; lineIds: string[]; notes: string[]
}
export type Outcome = { ok: true; figures: Figures } | { ok: false; reason: string }
export type Blockers = { open_exceptions: number; unapproved_mappings: number; existing: { id: string; status: string; payable: number } | null }

/** A hash of everything the pack's figures depend on. If any input changes (a line, the rule, the commitment, an exception), the hash changes and the pack is stale. */
export function fingerprint(o: Outcome, b: Blockers): string {
  const body = o.ok
    ? { ok: true, rule: o.figures.ruleId, commitment: o.figures.commitmentId, pct: o.figures.percentage, elig: o.figures.eligible_business, ent: o.figures.entitlement, adv: o.figures.advances_applied, oth: o.figures.other_deductions, pay: o.figures.payable, lines: [...o.figures.lineIds].sort() }
    : { ok: false, reason: o.reason }
  return createHash('sha256').update(JSON.stringify({ body, ex: b.open_exceptions, um: b.unapproved_mappings, st: b.existing ? `${b.existing.id}:${b.existing.status}:${b.existing.payable}` : null })).digest('hex')
}

/** Names the blockers a reviewer must clear before this period can be paid. */
export function blockerList(o: Outcome, b: Blockers): string[] {
  const out: string[] = []
  if (!o.ok) out.push(`Cannot be calculated: ${o.reason}`)
  if (b.open_exceptions > 0) out.push(`${b.open_exceptions} statement line(s) in the period are unresolved in the exception queue and are not counted.`)
  if (b.unapproved_mappings > 0) out.push(`${b.unapproved_mappings} pharmacy mapping(s) for this doctor are waiting for approval.`)
  if (b.existing && b.existing.status !== 'void') out.push(`A settlement already exists for this period (${b.existing.status}).`)
  return out
}

export type Prior = { period_start: string; period_end: string; payable: number; eligible_business: number; status: string }
/** Flags a large swing against the previous period. Not an accusation: a prompt for the reviewer to look. */
export function unusualChange(prev: Prior | null, cur: Figures | null): { flag: boolean; change_pct: number | null; text: string } {
  if (!prev || !cur) return { flag: false, change_pct: null, text: prev ? 'The current period could not be calculated, so there is nothing to compare.' : 'No earlier settlement for this doctor to compare with.' }
  if (prev.eligible_business <= 0) return { flag: false, change_pct: null, text: 'The previous period had no eligible business, so a percentage change is not meaningful.' }
  const pct = Math.round(((cur.eligible_business - prev.eligible_business) / prev.eligible_business) * 1000) / 10
  return { flag: Math.abs(pct) >= 50, change_pct: pct, text: `Eligible business is ${pct >= 0 ? 'up' : 'down'} ${Math.abs(pct)}% on the previous settlement (${prev.period_start} to ${prev.period_end}).` }
}

export const noLinks = (s: string) => !/https?:\/\/|www\./i.test(s)
