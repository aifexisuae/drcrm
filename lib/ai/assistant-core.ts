/**
 * Pure helpers for the AI assistant (no database, no network), so they can be unit tested.
 * The assistant never lets the model invent numbers: every figure it can talk about is gathered by code
 * (assistant.ts), handed over as FACTS, and the model only explains them.
 */
import { normName, normTax, similarity } from '../statements/match'

export type Card = { title: string; detail: string; href: string; action: string; tone?: 'amber' | 'red' | 'blue' | 'green' }

export const SYSTEM_PROMPT = `You are the Nemus CRM assistant, built into a pharma doctor-business and settlement system.
Rules you must follow:
- Answer ONLY from the FACTS and PROCESS sections below. Never invent or estimate a number, name, date or status.
- If the answer is not in FACTS, say you cannot see it. The signed-in person may simply not have access to it. Do not guess.
- You are read-only. You cannot approve, pay, edit or delete anything. When an action is needed, say which page and which button, and that a person must click it.
- Keep answers short: plain sentences, or a few lines starting with "- ". No markdown headings, no tables, no bold.
- Quote amounts exactly as they appear in FACTS, with the currency.
- When asked to draft a message, write it ready to send: a greeting, two to four short sentences, a thank-you. Use the names from FACTS.`

/** The settlement process in plain words. Shipped with every question so "how do I..." needs no database lookup. */
export const PROCESS_HELP = `PROCESS (how the system works)
1. Masters: doctors, pharmacies (with tax IDs and aliases) and distributors are created, usually by bulk import. Each doctor has an MR and an ASM. Doctor-pharmacy mappings are approved by a Compliance Officer.
2. Commitment: a doctor's committed percentage of business, with a start date and an optional supporting document. One person proposes it, a different person (Compliance) approves it.
3. Advance: money paid to a doctor up front. One person records it, a different person approves it. It is deducted from later settlements.
4. Rules and compliance: a business rule says what counts as eligible business (net of credit notes or not, the match confidence threshold). A country rule pack must be approved before any payment.
5. Statements: Sales Operations uploads each distributor's monthly statement (PDF, CSV or Excel). Lines are matched to pharmacies by tax ID, then exact name or alias, then close name. Anything uncertain becomes an Exception. Nothing in an exception counts for any doctor until a person resolves it.
6. Settlement: Sales Operations calculates it for a doctor and period. Eligible business = invoices minus credit notes and returns for the pharmacies mapped to that doctor. Entitlement = eligible business x commitment percentage. Payable = entitlement - advances deducted - other deductions.
7. Verification: the doctor's ASM and MR each confirm the business, or report a discrepancy with a comment.
8. Approval: someone who did not create the settlement approves it (maker-checker). Then a third person authorises the payment. Then payment is recorded with a reference, mode, date and optionally the doctor's acknowledgement. Finance can place a settlement on hold with a reason.
9. Everything is written to a tamper-evident audit log.
Statuses: draft, awaiting ASM/MR verification, verified, approved, paid. Also on hold and void.`

export const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s)

export type Topics = { waiting: boolean; advances: boolean; exceptions: boolean; money: boolean; distributors: boolean }
export function topics(q: string): Topics {
  const t = q.toLowerCase()
  return {
    waiting: /waiting|pending|to ?do|to-do|next step|what (should|do|can) i|my (task|queue|work)|blocked|blocking|can'?t|cannot|why (can|am)|stuck|need(s)? (my|me)|action/.test(t),
    advances: /advance/.test(t),
    exceptions: /exception|unmatched|not matched|match|duplicate|conflict/.test(t),
    money: /total|how much|business|eligible|payable|entitle|top |highest|lowest|biggest|settled|paid|paying|payment/.test(t),
    distributors: /distributor|statement|invoice|stockist/.test(t),
  }
}

/** Doctors named in a question: full name, or a distinctive word of the name (e.g. "Layla", "Hassan"). At most `max`. */
export function mentionedDoctors<T extends { name: string }>(question: string, doctors: T[], max = 3): T[] {
  const q = ' ' + normName(question) + ' '
  const hits: { d: T; score: number }[] = []
  for (const d of doctors) {
    const full = normName(d.name).replace(/^dr /, '')
    if (!full) continue
    if (q.includes(' ' + full + ' ')) { hits.push({ d, score: 100 + full.length }); continue }
    const words = full.split(' ').filter(w => w.length >= 4)
    const n = words.filter(w => q.includes(' ' + w + ' ')).length
    if (n > 0) hits.push({ d, score: n * 10 })
  }
  // A full-name hit is decisive: a doctor who only shares a surname is not what the person meant.
  const exact = hits.filter(h => h.score >= 100)
  return (exact.length ? exact : hits).sort((a, b) => b.score - a.score).slice(0, max).map(h => h.d)
}

export type CandidateInput = { id: string; code: string; registered_name: string; trading_name: string | null; tax_id: string | null }
export type Candidate = { id: string; code: string; name: string; score: number; why: string }

/** Ranks pharmacies for one unmatched statement line: tax ID first, then the best of registered name, trading name and aliases. */
export function rankCandidates(
  rawName: string, rawTax: string | null, pharmacies: CandidateInput[], aliases: { pharmacy_id: string; alias: string }[], limit = 3,
): Candidate[] {
  const tax = normTax(rawTax)
  const out: Candidate[] = []
  for (const p of pharmacies) {
    if (tax && normTax(p.tax_id) === tax) { out.push({ id: p.id, code: p.code, name: p.registered_name, score: 100, why: 'Same tax ID' }); continue }
    let best = similarity(rawName, p.registered_name), why = 'Close to the registered name'
    if (p.trading_name) { const s = similarity(rawName, p.trading_name); if (s > best) { best = s; why = 'Close to the trading name' } }
    for (const a of aliases) {
      if (a.pharmacy_id !== p.id) continue
      const s = similarity(rawName, a.alias)
      if (s > best) { best = s; why = `Close to a saved alias (${a.alias})` }
    }
    if (best >= 40) out.push({ id: p.id, code: p.code, name: p.registered_name, score: Math.round(best), why })
  }
  return out.sort((a, b) => b.score - a.score).slice(0, limit)
}

/** 'YYYY-MM' -> first and last day. Falls back to the previous full month for anything that is not a valid month. */
export function monthRange(ym: string | undefined, now = new Date()): { ym: string; from: string; to: string; label: string } {
  let y: number, m: number
  const ok = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(ym ?? '')
  if (ok) { y = Number(ok[1]); m = Number(ok[2]) } else {
    const prev = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1))
    y = prev.getUTCFullYear(); m = prev.getUTCMonth() + 1
  }
  const mm = String(m).padStart(2, '0')
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate()
  const label = new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })
  return { ym: `${y}-${mm}`, from: `${y}-${mm}-01`, to: `${y}-${mm}-${String(last).padStart(2, '0')}`, label }
}

export type SettlementFacts = {
  doctor: string; periodFrom: string; periodTo: string; status: string; currency: string
  eligible: number; percentage: number; entitlement: number; advances: number; other: number; adjustments: number; payable: number
  ruleBase: string; creditNotesDeducted: boolean | null; commitmentVersion: number | null; ruleVersion: number | null
}
const STATUS_TEXT: Record<string, string> = {
  draft: 'a draft that has not been submitted', pending_verification: 'waiting for the ASM and MR to confirm the business', verified: 'verified and waiting for approval',
  approved: 'approved and waiting for payment authorisation and payment', on_hold: 'on hold', paid: 'paid', void: 'void',
}
export const statusText = (s: string) => STATUS_TEXT[s] ?? s

/** Plain explanation built only from the numbers. Used when no AI model is reachable, and as the model's reference answer. */
export function explainSettlementText(f: SettlementFacts, fmt: (n: number) => string): string {
  const base = f.ruleBase === 'net'
    ? (f.creditNotesDeducted ? 'invoices less credit notes and returns' : 'invoices (credit notes are not deducted under this rule)')
    : 'the business base set in the rule'
  const lines = [
    `${f.doctor}, ${f.periodFrom} to ${f.periodTo}: this settlement is ${statusText(f.status)}.`,
    `- Eligible business is ${fmt(f.eligible)}, being ${base}, for pharmacies mapped to this doctor (rule v${f.ruleVersion ?? '?'}).`,
    `- Entitlement is ${f.percentage}% of that, which is ${fmt(f.entitlement)} (commitment v${f.commitmentVersion ?? '?'}).`,
    `- Advances already paid and deducted: ${fmt(f.advances)}. Other deductions: ${fmt(f.other)}.`,
  ]
  if (f.adjustments) lines.push(`- Approved manual adjustments: ${fmt(f.adjustments)}.`)
  lines.push(`- Payable: ${fmt(f.entitlement)} - ${fmt(f.advances)} - ${fmt(f.other)}${f.adjustments ? ` - ${fmt(f.adjustments)}` : ''} = ${fmt(f.payable)}.`)
  return lines.join('\n')
}

export function reminderFallback(who: string[], doctor: string, period: string, stage: string): string {
  const to = who.length ? who.join(' and ') : 'team'
  return `Hello ${to},\n\nA gentle reminder that the settlement for ${doctor} (${period}) is ${stage}. Could you please take a look today so we can keep the payment on schedule? The link is in the Settlements page.\n\nThank you.`
}
