import { APP_NAME } from '../brand'
/**
 * Pure helpers for the AI assistant (no database, no network), so they can be unit tested.
 * The assistant never lets the model invent numbers: every figure it can talk about is gathered by code
 * (assistant.ts), handed over as FACTS, and the model only explains them.
 */
import { normName, normTax, similarity } from '../statements/match'

export type Card = { title: string; detail: string; href: string; action: string; tone?: 'amber' | 'red' | 'blue' | 'green' }

export const SYSTEM_PROMPT = `You are the ${APP_NAME} assistant, built into a pharma doctor-business and settlement system.
Rules you must follow:
- Answer ONLY from the FACTS and PROCESS sections below. Never invent or estimate a number, name, date or status.
- If the answer is not in FACTS, say you cannot see it. The signed-in person may simply not have access to it. Do not guess.
- You are read-only. You cannot approve, pay, edit or delete anything. When an action is needed, say which page and which button, and that a person must click it.
- Keep answers short: plain sentences, or a few lines starting with "- ". No markdown headings, no tables, no bold.
- Quote amounts exactly as they appear in FACTS, with the currency. For sales questions use the percentages and rankings already given in FACTS; do not work out growth or shares yourself.
- A month's sales are complete only when its statements have arrived. When FACTS say statements are missing or late, say so next to any total for that month.
- When asked to draft a message, write it ready to send: a greeting, two to four short sentences, a thank-you. Use the names from FACTS.`

/** The settlement process in plain words. Shipped with every question so "how do I..." needs no database lookup. */
export const PROCESS_HELP = `PROCESS (how the system works)
1. Masters: doctors, chemists (with tax IDs and aliases) and distributors are created, usually by bulk import. Each doctor has an MR and an ASM. Doctor-chemist mappings are approved by a Compliance Officer.
2. Commitment: a doctor's committed percentage of business, with a start date and an optional supporting document. One person proposes it, a different person (Compliance) approves it.
3. Advance: money paid to a doctor up front. One person records it, a different person approves it. It is deducted from later settlements.
4. Rules and compliance: a business rule says what counts as eligible business (net of credit notes or not, the match confidence threshold). A country rule pack must be approved before any payment.
5. Statements: Sales Operations uploads each distributor's monthly statement (PDF, CSV or Excel). Lines are matched to chemists by tax ID, then exact name or alias, then close name. Anything uncertain becomes an Exception. Nothing in an exception counts for any doctor until a person resolves it.
6. Settlement: Sales Operations calculates it for a doctor and period. Eligible business = invoices minus credit notes and returns for the chemists mapped to that doctor. Entitlement = eligible business x commitment percentage. Payable = entitlement - advances deducted - other deductions.
7. Verification: the doctor's ASM confirms the business (an MR confirms too only if the organisation has MR login approval switched on), or report a discrepancy with a comment.
8. Approval: someone who did not create the settlement approves it (maker-checker). Then a third person authorises the payment. Then payment is recorded with a reference, mode, date and optionally the doctor's acknowledgement. Finance can place a settlement on hold with a reason.
9. Everything is written to a tamper-evident audit log.
Statuses: draft, awaiting ASM/MR verification, verified, approved, paid. Also on hold and void.`

export const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s)

export type Topics = { waiting: boolean; advances: boolean; exceptions: boolean; money: boolean; distributors: boolean; sales: boolean }
export function topics(q: string): Topics {
  const t = q.toLowerCase()
  return {
    waiting: /waiting|pending|to ?do|to-do|next step|what (should|do|can) i|my (task|queue|work)|blocked|blocking|can'?t|cannot|why (can|am)|stuck|need(s)? (my|me)|action/.test(t),
    advances: /advance/.test(t),
    exceptions: /exception|unmatched|not matched|match|duplicate|conflict/.test(t),
    money: /total|how much|business|eligible|payable|entitle|top |highest|lowest|biggest|settled|paid|paying|payment/.test(t),
    distributors: /distributor|statement|invoice|stockist/.test(t),
    sales: /\b(sales?|sold|revenue|growth|grew|growing|target|targets|achiev\w*|trend|ytd|year to date|abc|pareto|concentrat\w*|active chemists?|inactive|lapsed|new chemists?|(top|best|worst|biggest) (chemists?|pharmac\w+|products?|distributors?)|declin\w+|dropped|fell|rose)\b/.test(t),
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
  draft: 'a draft that has not been submitted', pending_verification: 'waiting for the ASM to confirm the business', verified: 'verified and waiting for approval',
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
    `- Eligible business is ${fmt(f.eligible)}, being ${base}, for chemists mapped to this doctor (rule v${f.ruleVersion ?? '?'}).`,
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


const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
/** The month a sales question is about, as 'YYYY-MM', or null when it names none. Understands "2026-10", "october", "oct 2025", "this month", "last month". */
export function questionMonth(q: string, now = new Date()): string | null {
  const t = q.toLowerCase()
  const ym = (y: number, m: number) => `${y}-${String(m).padStart(2, '0')}`
  const iso = /\b(\d{4})-(0[1-9]|1[0-2])\b/.exec(t)
  if (iso) return ym(Number(iso[1]), Number(iso[2]))
  const y = now.getUTCFullYear(), m = now.getUTCMonth() + 1
  if (/\blast month\b|\bprevious month\b/.test(t)) return m === 1 ? ym(y - 1, 12) : ym(y, m - 1)
  if (/\bthis month\b|\bcurrent month\b/.test(t)) return ym(y, m)
  // whole month names or the usual short forms only, so "decline", "market" or "novel" are never read as December, March or November
  const FULL = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']
  const named = new RegExp(`\\b(${FULL.join('|')}|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec)\\b(?:\\s+(\\d{4}))?`).exec(t)
  if (named) {
    const idx = MONTHS.findIndex(x => named[1].startsWith(x))
    // "may" is also a verb: only treat it as a month when a year follows or the question is about sales
    if (idx >= 0 && !(named[1] === 'may' && !named[2] && !/sales?|target|month/.test(t))) {
      const year = named[2] ? Number(named[2]) : (idx + 1 > m ? y - 1 : y)
      return ym(year, idx + 1)
    }
  }
  return null
}

export type SalesFacts = {
  monthLabel: string; usedLatest: boolean
  o: { net: number; returns: number; lines: number; prev_month: number; prev_year: number; ytd: number; prev_ytd: number; active_chemists: number; new_chemists: number; lapsed_chemists: number; top10_share: number; target: number | null }
  trend: { label: string; net: number; target: number | null }[]
  chemists: { rank: number; name: string; value: number; share: number; abc: string }[]; chemistsTotal: number
  splits: { title: string; rows: { label: string; value: number; share: number }[] }[]
  statements: { overdue: number; awaiting: number; failed: number; received: number }
}
const pct = (now: number, before: number) => (before ? `${((now - before) / Math.abs(before) * 100).toFixed(1)}%` : 'no earlier figure')

/** Sales figures as plain lines for the model. All growth and share figures are worked out here, so the model only has to quote them. */
export function salesFactsText(f: SalesFacts, fmt: (n: number) => string): string {
  const o = f.o
  const L: string[] = [`SALES FOR ${f.monthLabel.toUpperCase()}${f.usedLatest ? ' (the latest month with sales; the question named no month)' : ''}. Net sales means invoices minus returns and credit notes. A chemist is active in a month when it has at least one sale.`]
  L.push(`- Net sales ${fmt(o.net)} from ${o.lines} lines; returns and credit notes ${fmt(o.returns)}.`)
  L.push(`- Last month ${fmt(o.prev_month)} (change ${pct(o.net, o.prev_month)}). Same month last year ${fmt(o.prev_year)} (change ${pct(o.net, o.prev_year)}).`)
  L.push(`- Year to date ${fmt(o.ytd)} against ${fmt(o.prev_ytd)} for the same period last year (change ${pct(o.ytd, o.prev_ytd)}).`)
  L.push(o.target === null ? '- No sales target is set for this month.' : `- Target ${fmt(o.target)}; achieved ${o.target > 0 ? ((o.net / o.target) * 100).toFixed(1) : '0'}%.`)
  L.push(`- Active chemists ${o.active_chemists}; new this month ${o.new_chemists}; lapsed (bought in the previous three months, nothing this month) ${o.lapsed_chemists}. The top 10 chemists made ${o.top10_share}% of the month.`)
  const s = f.statements
  L.push(s.overdue + s.awaiting + s.failed > 0
    ? `- COMPLETENESS: statements for this month are not all in: ${s.overdue} overdue, ${s.awaiting} awaited, ${s.failed} failed to read; ${s.received} received. Totals may rise.`
    : `- COMPLETENESS: every expected statement for this month has arrived (${s.received}) or no schedule is set up.`)
  if (f.trend.length) L.push('LAST 12 MONTHS (net sales, target): ' + f.trend.map(t => `${t.label} ${fmt(t.net)}${t.target === null ? '' : ` / ${fmt(t.target)}`}`).join('; '))
  if (f.chemists.length) L.push(`TOP CHEMISTS, YEAR TO DATE (of ${f.chemistsTotal}; class A = first 80% of sales, B = next 15%, C = last 5%): ` + f.chemists.map(c => `${c.rank}. ${c.name} ${fmt(c.value)} (${c.share}%, class ${c.abc})`).join('; '))
  for (const sp of f.splits) if (sp.rows.length) L.push(`${sp.title.toUpperCase()}: ` + sp.rows.slice(0, 8).map(r => `${r.label} ${fmt(r.value)} (${r.share}%)`).join('; '))
  return L.join('\n')
}
