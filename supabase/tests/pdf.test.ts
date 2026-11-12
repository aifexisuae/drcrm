import { describe, it, expect } from 'vitest'
import { chunkText, parseAiRows, verifyRows, rowsToCsv, HEADER } from '../../lib/statements/pdf'
import { autoMap, detectHeaderRow, extractLines, parseCsv, missingRequired } from '../../lib/statements/parse'

const src = `Gulf Med Distribution
INV-1001 05/08/2026 Al Noor Pharmacy 1,00,000.00
CN-77 09/08/2026 Al Noor Pharmacy (10,000.00)`

describe('PDF extraction safety', () => {
  it('parses a fenced JSON reply', () => {
    const r = parseAiRows('Here you go:\n```json\n[{"invoice_ref":"INV-1001","date":"2026-08-05","pharmacy_name":"Al Noor Pharmacy","value":100000}]\n```')
    expect(r).toHaveLength(1)
  })
  it('returns nothing for garbage', () => { expect(parseAiRows('sorry, cannot')).toEqual([]); expect(parseAiRows('[oops')).toEqual([])
    // a reply cut off mid-row still yields the complete rows
    expect(parseAiRows('[{"invoice_ref":"A","value":1},{"invoice_ref":"B","val')).toHaveLength(1) })
  it('rejects rows whose invoice number or amount is not in the PDF', () => {
    const rows = [
      { invoice_ref: 'INV-1001', date: '2026-08-05', pharmacy_name: 'Al Noor Pharmacy', value: 100000 },
      { invoice_ref: 'INV-9999', date: '2026-08-05', pharmacy_name: 'Ghost Pharmacy', value: 100000 },
      { invoice_ref: 'CN-77', date: '2026-08-09', pharmacy_name: 'Al Noor Pharmacy', value: 55555, doc_type: 'credit_note' },
      { invoice_ref: 'CN-77', date: '2026-08-09', pharmacy_name: 'Al Noor Pharmacy', value: -10000, doc_type: 'credit_note' },
    ]
    const { ok, rejected } = verifyRows(rows, src)
    expect(ok.map(r => r.invoice_ref)).toEqual(['INV-1001', 'CN-77'])
    expect(rejected).toHaveLength(2)
  })
  it('the generated CSV flows through the normal column mapping and extraction', () => {
    const csv = rowsToCsv([
      { invoice_ref: 'INV-1001', date: '2026-08-05', pharmacy_name: 'Al Noor Pharmacy', value: 100000, doc_type: 'invoice' },
      { invoice_ref: 'CN-77', date: '2026-08-09', pharmacy_name: 'Al Noor Pharmacy', value: 10000, doc_type: 'credit_note' },
    ])
    const rows = parseCsv(csv)
    const idx = detectHeaderRow(rows)
    expect(rows[idx]).toEqual(HEADER)
    const map = autoMap(rows[idx])
    expect(missingRequired(map)).toEqual([])
    const ex = extractLines({ rows, headerIdx: idx, map, dateOrder: 'dmy', distributorId: 'd', periodStart: '2026-07-01', periodEnd: '2026-09-30' })
    expect(ex.lines.map(l => l.value)).toEqual([100000, -10000])
  })
  it('chunks on line boundaries and caps the count', () => {
    const big = Array.from({ length: 5000 }, (_, i) => `INV-${i} 01/08/2026 Pharmacy ${i} 100.00`).join('\n')
    const { chunks, truncated } = chunkText(big, 3000)
    expect(chunks.length).toBe(12); expect(truncated).toBe(true)
    expect(chunks.every(c => c.length <= 3100)).toBe(true)
  })
})
