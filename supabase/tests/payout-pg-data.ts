// Test-only: the Payout Review agent's data over a plain database connection. The figures come from the real calculate().
import type { Client } from 'pg'
import type { PayoutData } from '../../lib/agents/payout/data'
import { calculate } from '../../lib/settlements/calc'

export function pgPayout(c: Client, opts: { percentage?: number } = {}): PayoutData {
  const pct = opts.percentage ?? 10
  return {
    async canReview(org, user, doctor) { return (await c.query('select agent_user_can_calculate($1,$2,$3) ok', [org, user, doctor])).rows[0].ok === true },
    async doctor(org, id) { return (await c.query('select id, code, name, active, null::text cleared_till from doctors where org_id=$1 and id=$2', [org, id])).rows[0] ?? null },
    async build(org, _u, doctor, start, end) {
      const l = (await c.query(`select s.id, s.pharmacy_id, s.doc_type, s.value::float8 value from statement_lines s
        where s.org_id=$1 and s.txn_date between $3 and $4 and s.pharmacy_id in (select pharmacy_id from doctor_pharmacy_map where org_id=$1 and doctor_id=$2 and status='approved')`, [org, doctor, start, end])).rows
      if (!l.length) return { ok: false, reason: 'No matched statement lines for this doctor in the period.' }
      const r = calculate({ lines: l.map(x => ({ id: x.id, pharmacy_id: x.pharmacy_id, doc_type: x.doc_type, value: x.value, collected_value: null })), rule: { business_base: 'gross', credit_notes_deducted: false }, percentage: pct, advances: [], otherDeductions: 0 })
      return { ok: true, figures: { currency: 'INR', ruleId: 'rule-1', commitmentId: 'c-1', percentage: r.percentage, eligible_business: r.eligible_business, entitlement: r.entitlement, advances_applied: r.advances_applied, other_deductions: r.other_deductions, payable: r.payable, lineCount: r.lines.length, lineIds: r.lines.map(x => x.line_id), notes: r.warnings } }
    },
    async blockers(org, doctor, start, end) {
      const ex = (await c.query(`select count(*)::int n from statement_lines where org_id=$1 and match_status in ('exception','pending') and txn_date between $2 and $3`, [org, start, end])).rows[0].n
      const um = (await c.query(`select count(*)::int n from doctor_pharmacy_map where org_id=$1 and doctor_id=$2 and status='proposed'`, [org, doctor])).rows[0].n
      const st = (await c.query(`select id, status, payable::float8 payable from settlements where org_id=$1 and doctor_id=$2 and period_start=$3 and period_end=$4 and status<>'void'`, [org, doctor, start, end])).rows[0]
      return { open_exceptions: ex, unapproved_mappings: um, existing: st ?? null }
    },
    async prior() { return null },
    async savePack(org, user, doctor, start, end, caseId, pack, fp, narrative) {
      return (await c.query('select payout_pack_save($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9) id', [org, user, doctor, start, end, caseId, JSON.stringify(pack), fp, narrative])).rows[0].id
    },
    async pack(org, doctor, start, end) { return (await c.query('select id, fingerprint, refreshed_at::text from payout_review_packs where org_id=$1 and doctor_id=$2 and period_start=$3 and period_end=$4', [org, doctor, start, end])).rows[0] ?? null },
  }
}
