// Chemist Exception agent: the data it reads and writes. One interface, two implementations (Supabase here, a database connection in tests).
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Pharmacy, Alias, DistCode } from '@/lib/statements/match'
import type { Mapping } from './pure'

export type LineInfo = {
  id: string; distributor_id: string; distributor_name: string | null; file_id: string; filename: string | null; invoice_ref: string; txn_date: string
  pharmacy_name_raw: string; pharmacy_tax_id_raw: string | null; value: number; currency: string; match_status: string; pharmacy_id: string | null
}
export type Master = Pharmacy & { code: string }
export type ChemistData = {
  line(orgId: string, lineId: string): Promise<LineInfo | null>
  /** Every text the source rows of this line carried (chemist, address, other columns), for PIN and address evidence. */
  sourceTexts(orgId: string, lineId: string): Promise<string[]>
  master(orgId: string): Promise<Master[]>
  distributorLinks(orgId: string, distributorId: string): Promise<DistCode[]>
  mappings(orgId: string, distributorId: string): Promise<Mapping[]>
  /** Set the line's outlet and close its open exception. Returns false when the line was already resolved or changed. */
  assign(orgId: string, lineId: string, pharmacyId: string, method: 'alias' | 'manual', resolution: string, userId: string | null): Promise<boolean>
  decide(orgId: string, m: { distributorId: string; rawNorm: string; pin: string | null; pharmacyId: string; status: 'approved' | 'rejected'; evidence: Record<string, unknown>; caseId: string | null; userId: string | null }): Promise<string | null>
}
export type { Alias }

/** What a tool receives in ctx.db: the Supabase service client in production, or { chemist } in tests. */
export function dataOf(db: unknown): ChemistData {
  const d = db as { chemist?: ChemistData }
  if (d?.chemist) return d.chemist
  return supabaseData(db as SupabaseClient)
}

export function supabaseData(sb: SupabaseClient): ChemistData {
  const fail = (e: { message: string } | null) => { if (e) throw new Error(e.message) }
  return {
    async line(org, id) {
      const { data, error } = await sb.from('statement_lines').select('id,distributor_id,file_id,invoice_ref,txn_date,pharmacy_name_raw,pharmacy_tax_id_raw,value,currency,match_status,pharmacy_id').eq('org_id', org).eq('id', id).maybeSingle()
      fail(error); if (!data) return null
      const [{ data: f }, { data: d }] = await Promise.all([
        sb.from('statement_files').select('filename').eq('org_id', org).eq('id', data.file_id).maybeSingle(),
        sb.from('distributors').select('name').eq('org_id', org).eq('id', data.distributor_id).maybeSingle(),
      ])
      return { ...data, value: Number(data.value), filename: f?.filename ?? null, distributor_name: d?.name ?? null } as LineInfo
    },
    async sourceTexts(org, id) {
      const { data, error } = await sb.from('statement_source_rows').select('detail').eq('org_id', org).eq('line_id', id).limit(20)
      fail(error)
      const out: string[] = []
      for (const r of data ?? []) for (const v of Object.values((r.detail ?? {}) as Record<string, unknown>)) if (typeof v === 'string' && v) out.push(v)
      return out
    },
    async master(org) {
      const { data, error } = await sb.from('pharmacies').select('id,code,registered_name,trading_name,tax_id,active,address').eq('org_id', org).eq('active', true).limit(20000)
      fail(error); return (data ?? []) as Master[]
    },
    async distributorLinks(org, dist) {
      const { data, error } = await sb.from('pharmacy_distributors').select('distributor_id,pharmacy_id,distributor_code').eq('org_id', org).eq('distributor_id', dist).limit(20000)
      fail(error); return (data ?? []) as DistCode[]
    },
    async mappings(org, dist) {
      const { data, error } = await sb.from('chemist_mappings').select('id,distributor_id,raw_norm,pin,pharmacy_id,status,evidence').eq('org_id', org).eq('distributor_id', dist).limit(5000)
      fail(error); return (data ?? []) as Mapping[]
    },
    async assign(org, lineId, pharmacyId, method, resolution, userId) {
      const l = await sb.from('statement_lines').update({ pharmacy_id: pharmacyId, match_method: method, match_status: 'matched', match_confidence: null }, { count: 'exact' })
        .eq('org_id', org).eq('id', lineId).in('match_status', ['pending', 'exception'])
      if (l.error || !l.count) return false
      const e = await sb.from('match_exceptions').update({ status: 'resolved', resolution, resolved_by: userId, resolved_at: new Date().toISOString() }).eq('org_id', org).eq('line_id', lineId).eq('status', 'open')
      fail(e.error); return true
    },
    async decide(org, m) {
      const { data, error } = await sb.rpc('chemist_mapping_decide', { p_org: org, p_distributor: m.distributorId, p_raw_norm: m.rawNorm, p_pin: m.pin, p_pharmacy: m.pharmacyId, p_status: m.status, p_evidence: m.evidence, p_case: m.caseId, p_user: m.userId })
      fail(error); return (data as string | null) ?? null
    },
  }
}
