import { matchPharmacy, type Index } from './match'
import type { ExtractedLine } from './parse'
import type { SsLine } from './stocksale'

/** Turns extracted statement lines into database rows (statement_lines) and review items (match_exceptions). */
export function buildRows(opts: {
  lines: (ExtractedLine | SsLine)[]; idx: Index; threshold: number; orgId: string; currency: string
  file: { id: string; distributor_id: string }; newId: () => string
}) {
  const { lines, idx, threshold, orgId, currency, file, newId } = opts
  const lineRows: Record<string, unknown>[] = []
  const exceptions: Record<string, unknown>[] = []
  const counts = { matched: 0, exception: 0, floating: 0 }
  for (const l of lines) {
    const id = newId()
    const m = matchPharmacy(idx, l.pharmacy_name_raw, l.pharmacy_tax_id_raw, threshold, l.pharmacy_address_raw, file.distributor_id)
    lineRows.push({
      id, org_id: orgId, file_id: file.id, distributor_id: file.distributor_id, line_no: l.line_no, doc_type: l.doc_type,
      invoice_ref: l.invoice_ref, line_ref: l.line_ref, txn_date: l.txn_date, pharmacy_name_raw: l.pharmacy_name_raw,
      pharmacy_tax_id_raw: l.pharmacy_tax_id_raw, sku: l.sku, quantity: l.quantity, value: l.value, currency,
      collected_value: l.collected_value, dedupe_key: l.dedupe_key,
      product_raw: l.product_raw ?? null, rate: l.rate ?? null, free_quantity: l.free_quantity ?? null,
      ...('product_id' in l ? { product_id: l.product_id, free_quantity: l.free_quantity, ptr_value: l.ptr_value, nrv_value: l.nrv_value } : {}),
      pharmacy_id: m.status === 'matched' ? m.pharmacyId : null,
      match_method: m.status === 'matched' ? m.method : null,
      match_confidence: m.confidence ?? null,
      // A chemist nothing in the master resembles is a floating sale, not an exception. Doubtful or ambiguous matches still go to review.
      match_status: m.status === 'matched' ? 'matched' : m.kind === 'unmatched' ? 'floating' : 'exception',
    })
    if (m.status === 'matched') counts.matched++
    else if (m.kind === 'unmatched') counts.floating++
    else {
      counts.exception++
      exceptions.push({ org_id: orgId, line_id: id, kind: m.kind, suggested_pharmacy_id: m.suggestedPharmacyId, confidence: m.confidence, detail: m.detail })
    }
  }
  return { lineRows, exceptions, counts }
}
