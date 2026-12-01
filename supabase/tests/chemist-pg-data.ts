// Test-only: the Chemist agent's data over a plain database connection.
import type { Client } from 'pg'
import type { ChemistData } from '../../lib/agents/chemist/data'

export function pgChemist(c: Client): ChemistData {
  return {
    async line(org, id) {
      const r = await c.query(`select l.id,l.distributor_id,d.name distributor_name,l.file_id,f.filename,l.invoice_ref,l.txn_date::text,l.pharmacy_name_raw,l.pharmacy_tax_id_raw,l.value::float,l.currency,l.match_status,l.pharmacy_id
        from statement_lines l join statement_files f on f.id=l.file_id join distributors d on d.id=l.distributor_id where l.org_id=$1 and l.id=$2`, [org, id])
      return r.rows[0] ?? null
    },
    async sourceTexts(org, id) {
      const r = await c.query('select detail from statement_source_rows where org_id=$1 and line_id=$2', [org, id])
      return r.rows.flatMap(x => Object.values(x.detail as Record<string, unknown>).filter((v): v is string => typeof v === 'string' && !!v))
    },
    async master(org) { return (await c.query('select id,code,registered_name,trading_name,tax_id,active,address from pharmacies where org_id=$1 and active', [org])).rows },
    async distributorLinks(org, dist) { return (await c.query('select distributor_id,pharmacy_id,distributor_code from pharmacy_distributors where org_id=$1 and distributor_id=$2', [org, dist])).rows },
    async mappings(org, dist) { return (await c.query('select id,distributor_id,raw_norm,pin,pharmacy_id,status,evidence from chemist_mappings where org_id=$1 and distributor_id=$2', [org, dist])).rows },
    async assign(org, lineId, ph, method, resolution, user) {
      const u = await c.query(`update statement_lines set pharmacy_id=$3, match_method=$4, match_status='matched' where org_id=$1 and id=$2 and match_status in ('pending','exception')`, [org, lineId, ph, method])
      if (!u.rowCount) return false
      await c.query(`update match_exceptions set status='resolved', resolution=$3, resolved_by=$4, resolved_at=now() where org_id=$1 and line_id=$2 and status='open'`, [org, lineId, resolution, user])
      return true
    },
    async decide(org, m) {
      return (await c.query('select chemist_mapping_decide($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9) id', [org, m.distributorId, m.rawNorm, m.pin, m.pharmacyId, m.status, JSON.stringify(m.evidence), m.caseId, m.userId])).rows[0].id
    },
  }
}
