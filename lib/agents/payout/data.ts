// Payout Review agent: the data it reads and writes. One interface; the Supabase one reuses the existing settlement calculator.
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Blockers, Outcome, Prior } from './pure'

export type DoctorInfo = { id: string; code: string; name: string; active: boolean; cleared_till: string | null }
export type PackRow = { id: string; fingerprint: string; refreshed_at: string }
export type PayoutData = {
  canReview(orgId: string, userId: string | null, doctorId: string): Promise<boolean>
  doctor(orgId: string, doctorId: string): Promise<DoctorInfo | null>
  /** Works the figures out with the settlement calculator. Never saves anything. */
  build(orgId: string, userId: string, doctorId: string, start: string, end: string): Promise<Outcome>
  blockers(orgId: string, doctorId: string, start: string, end: string): Promise<Blockers>
  prior(orgId: string, doctorId: string, before: string): Promise<Prior | null>
  savePack(orgId: string, userId: string, doctorId: string, start: string, end: string, caseId: string, pack: unknown, fingerprint: string, narrative: string): Promise<string>
  pack(orgId: string, doctorId: string, start: string, end: string): Promise<PackRow | null>
}

export function dataOf(db: unknown): PayoutData {
  const d = db as { payout?: PayoutData }
  return d?.payout ?? supabaseData(db as SupabaseClient)
}

export function supabaseData(sb: SupabaseClient): PayoutData {
  const fail = (e: { message: string } | null) => { if (e) throw new Error(e.message) }
  return {
    async canReview(org, user, doctor) {
      if (!user) return false
      const { data, error } = await sb.rpc('agent_user_can_calculate', { p_org: org, p_user: user, p_doctor: doctor }); fail(error); return data === true
    },
    async doctor(org, id) {
      const { data, error } = await sb.from('doctors').select('id,code,name,active,cleared_till').eq('org_id', org).eq('id', id).maybeSingle(); fail(error); return (data as DoctorInfo | null) ?? null
    },
    async build(org, user, doctorId, start, end) {
      // The existing settlement service does all the arithmetic. It is loaded only here so nothing else pulls it in. Scope was checked by canReview first.
      const { buildSettlement } = await import('@/lib/settlements/service')
      try {
        const b = await buildSettlement({ sb, user: { id: user }, org: { id: org }, perms: [], roleName: '' } as never, { doctorId, start, end })
        const c = b.calc
        return { ok: true, figures: { currency: b.currency, ruleId: b.ruleId, commitmentId: b.commitmentId, percentage: c.percentage, eligible_business: c.eligible_business, entitlement: c.entitlement, advances_applied: c.advances_applied, other_deductions: c.other_deductions, payable: c.payable, lineCount: c.lines.length, lineIds: c.lines.map(l => l.line_id), notes: b.notes } }
      } catch (e) { return { ok: false, reason: (e as Error).message.slice(0, 400) } }
    },
    async blockers(org, doctorId, start, end) {
      const [ex, um, st] = await Promise.all([
        sb.from('statement_lines').select('id', { count: 'exact', head: true }).eq('org_id', org).in('match_status', ['exception', 'pending']).gte('txn_date', start).lte('txn_date', end),
        sb.from('doctor_pharmacy_map').select('id', { count: 'exact', head: true }).eq('org_id', org).eq('doctor_id', doctorId).neq('status', 'approved').neq('status', 'rejected'),
        sb.from('settlements').select('id,status,payable').eq('org_id', org).eq('doctor_id', doctorId).eq('period_start', start).eq('period_end', end).neq('status', 'void').maybeSingle(),
      ])
      fail(ex.error); fail(um.error); fail(st.error)
      return { open_exceptions: ex.count ?? 0, unapproved_mappings: um.count ?? 0, existing: st.data ? { id: st.data.id as string, status: st.data.status as string, payable: Number(st.data.payable) } : null }
    },
    async prior(org, doctorId, before) {
      const { data, error } = await sb.from('settlements').select('period_start,period_end,payable,eligible_business,status').eq('org_id', org).eq('doctor_id', doctorId).lt('period_end', before).neq('status', 'void').order('period_end', { ascending: false }).limit(1).maybeSingle()
      fail(error); return data ? { ...data, payable: Number(data.payable), eligible_business: Number(data.eligible_business) } as Prior : null
    },
    async savePack(org, user, doctor, start, end, caseId, pack, fp, narrative) {
      const { data, error } = await sb.rpc('payout_pack_save', { p_org: org, p_user: user, p_doctor: doctor, p_start: start, p_end: end, p_case: caseId, p_pack: pack, p_fingerprint: fp, p_narrative: narrative }); fail(error); return data as string
    },
    async pack(org, doctor, start, end) {
      const { data, error } = await sb.from('payout_review_packs').select('id,fingerprint,refreshed_at').eq('org_id', org).eq('doctor_id', doctor).eq('period_start', start).eq('period_end', end).maybeSingle(); fail(error); return (data as PackRow | null) ?? null
    },
  }
}
