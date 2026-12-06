import { describe, it, expect, vi } from 'vitest'
vi.mock('server-only', () => ({}))
import fs from 'node:fs'
import { parseAvenues, avenuesToCsv, looksLikeAvenues, type Run } from '../../lib/statements/avenues'
import { autoMap, extractLines, normHeader } from '../../lib/statements/parse'

const line = (y: number, sr: string, code: string, name: string, qty: string, val: string, amt: string, inv: string, d: string): Run[] => [
  { x: 11, y, s: sr }, { x: 33, y, s: code }, { x: 73, y, s: name }, { x: 215, y, s: '30 ML' }, { x: 272, y, s: 'B1' }, { x: 351.6, y, s: qty },
  { x: 386.6, y, s: '0.00' }, { x: 413.6, y, s: '0.00' }, { x: 452.5, y, s: '48.00' }, { x: 511.5, y, s: val }, { x: 548.3, y, s: '31-10-2027' }, { x: 672.5, y, s: amt }, { x: 707, y, s: inv }, { x: 769, y, s: d },
]
const total = (y: number, v: string, a: string): Run[] => [{ x: 10, y, s: 'Total of NEMUS :' }, { x: 670.5, y, s: a }, { x: 509.5, y: y - 1, s: v }]
const page = (...p: Run[][]): Run[] => p.flat()
const base: Run[] = [
  ...[{ x: 10, y: 441.2, s: 'CUS2379 - ALFAONE RETAIL, DHARWAD-580021' }, { x: 10, y: 425.5, s: 'NEMUS - DERMA' }],
]
const good = page(base, line(410.2, '1', 'PROD103', 'MINOIL 400 IU DROPS', '1.00', '46.08', '48.38', 'F-26-602666', '03-10-2026'), line(395.2, '2', 'PROD103', 'MINOIL', '2.00', '92.16', '96.76', 'F-26-602667', '04-10-2026'), total(380, '138.24', '145.14'),
  [{ x: 10, y: 300, s: 'Grand Total :' }, { x: 635.6, y: 300, s: '145.14' }, { x: 482.8, y: 299, s: '138.24' }])

describe('Avenues Area Wise Sales Report', () => {
  it('reads cells by position and proves subtotals and the grand total', () => {
    const r = parseAvenues([good])
    expect(r.ok).toBe(true)
    if (r.ok) { expect(r.rows).toHaveLength(2); expect(r.rows[0]).toMatchObject({ invoice_ref: 'F-26-602666', date: '2026-10-03', value: 46.08, qty: 1, code: 'PROD103' }); expect(r.chemists).toBe(1) }
  })
  it('writes the standard invoice CSV', () => {
    const r = parseAvenues([good]); if (!r.ok) throw new Error()
    const lines = avenuesToCsv(r.rows).split('\r\n')
    expect(lines[0].startsWith('Invoice No,Invoice Date,Customer Name,Tax ID,Item Code,Qty,Amount,Voucher Type,Collected Amount')).toBe(true)
    expect(lines[1].startsWith('F-26-602666,2026-10-03,"ALFAONE RETAIL, DHARWAD-580021 CUS2379",,PROD103,1,46.08,,,')).toBe(true)
  })
  it('keeps every other column of the report, and the standard columns still map correctly', () => {
    const r = parseAvenues([good]); if (!r.ok) throw new Error()
    const csv = avenuesToCsv(r.rows).split('\r\n')
    expect(csv[0]).toBe('Invoice No,Invoice Date,Customer Name,Tax ID,Item Code,Qty,Amount,Voucher Type,Collected Amount,Line No,Product Name,Packing,Batch No,Free Qty,Scheme %,Rate,Expiry Date,Amount incl. tax')
    expect(csv[1]).toBe('F-26-602666,2026-10-03,"ALFAONE RETAIL, DHARWAD-580021 CUS2379",,PROD103,1,46.08,,,PROD103-B1,MINOIL 400 IU DROPS,30 ML,B1,0.00,0.00,48.00,31-10-2027,48.38')
    const h = csv[0].split(',')
    const m = autoMap(h)
    expect(h[m.value!]).toBe('Amount'); expect(h[m.sku!]).toBe('Item Code'); expect(h[m.quantity!]).toBe('Qty'); expect(h[m.invoice_ref!]).toBe('Invoice No')
    const rows = csv.filter(Boolean).map(l => l.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/))
    const ex = extractLines({ rows, headerIdx: 0, map: m, dateOrder: 'ymd', distributorId: 'd', periodStart: '2026-10-01', periodEnd: '2026-10-31' })
    const d = ex.rowLog[0].detail
    expect(d['col:Rate']).toBe('48.00'); expect(d['col:Batch No']).toBe('B1'); expect(d['col:Expiry Date']).toBe('31-10-2027'); expect(d['col:Amount incl. tax']).toBe('48.38'); expect(d['col:Product Name']).toBe('MINOIL 400 IU DROPS')
    expect(normHeader('Rate')).toBe('rate')
  })
  it('gives two lines of the same product on one invoice different line numbers, so neither is dropped as a duplicate', () => {
    const two = page(base, line(410.2, '1', 'P1', 'X', '1.00', '10.00', '11.00', 'F-1', '03-10-2026'), line(395.2, '2', 'P1', 'X', '1.00', '10.00', '11.00', 'F-1', '03-10-2026'), total(380, '20.00', '22.00'),
      [{ x: 10, y: 300, s: 'Grand Total :' }, { x: 635.6, y: 300, s: '22.00' }, { x: 482.8, y: 299, s: '20.00' }])
    const r = parseAvenues([two]); if (!r.ok) throw new Error(r.reason)
    const csv = avenuesToCsv(r.rows).split('\r\n'), h = csv[0].split(','), m = autoMap(h)
    const rows = csv.filter(Boolean).map(l => l.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/))
    const ex = extractLines({ rows, headerIdx: 0, map: m, dateOrder: 'ymd', distributorId: 'd', periodStart: '2026-10-01', periodEnd: '2026-10-31' })
    expect(h[m.line_ref!]).toBe('Line No')
    expect(ex.lines).toHaveLength(2); expect(ex.duplicates).toHaveLength(0)
    expect(ex.lines.reduce((a, l) => a + l.value, 0)).toBe(20)
  })
  it('refuses when a subtotal does not match', () => {
    const bad = page(base, line(410.2, '1', 'P', 'X', '1.00', '46.08', '48.38', 'F-1', '03-10-2026'), total(380, '50.00', '48.38'))
    const r = parseAvenues([bad]); expect(r.ok).toBe(false)
  })
  it('refuses when the grand total does not match', () => {
    const bad = good.map(c => (c.s === '138.24' && c.y === 299 ? { ...c, s: '140.00' } : c))
    expect(parseAvenues([bad]).ok).toBe(false)
  })
  const f = '/tmp/pdfs/av.pdf'
  it.skipIf(!fs.existsSync(f))('reads the real 60-page Avenues PDF and matches its Grand Total', async () => {
    const { pdfToRuns, pdfToText } = await import('../../lib/statements/pdf-read')
    const buf = fs.readFileSync(f)
    expect(looksLikeAvenues(await pdfToText(buf))).toBe(true)
    const r = parseAvenues(await pdfToRuns(buf))
    if (!r.ok) throw new Error(r.reason)
    expect(r.rows).toHaveLength(711)
    expect(r.total).toBeCloseTo(518084.52, 1)
    // nothing may be lost as a "duplicate": every printed line becomes a sales line and they add up to the report
    const csv = avenuesToCsv(r.rows).split('\r\n').filter(Boolean), m = autoMap(csv[0].split(','))
    const ex = extractLines({ rows: csv.map(l => l.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/)), headerIdx: 0, map: m, dateOrder: 'ymd', distributorId: 'd', periodStart: '2026-10-01', periodEnd: '2026-10-31' })
    expect(ex.duplicates).toHaveLength(0)
    expect(ex.lines).toHaveLength(711)
    expect(ex.lines.reduce((a, l) => a + l.value, 0)).toBeCloseTo(518084.52, 1)
  }, 120000)
})

describe('every line keeps the same fields', () => {
  it('invoice lines carry the printed product, free quantity and rate', () => {
    const r = parseAvenues([good]); if (!r.ok) throw new Error()
    const csv = avenuesToCsv(r.rows).split('\r\n')
    const h = csv[0].split(','), m = autoMap(h)
    const rows = csv.filter(Boolean).map(l => l.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/))
    const ex = extractLines({ rows, headerIdx: 0, map: m, dateOrder: 'ymd', distributorId: 'd', periodStart: '2026-10-01', periodEnd: '2026-10-31' })
    expect(ex.lines[0].rate).toBe(48); expect(ex.lines[0].free_quantity).toBe(0); expect(ex.lines[0].product_raw).toBe('MINOIL 400 IU DROPS'); expect(ex.lines[0].sku).toBe('PROD103')
  })
  it('stock-and-sale rate is the value over the quantity, empty when there is none', async () => {
    const { unitRate } = await import('../../lib/statements/stocksale')
    expect(unitRate(6, 2372.58)).toBe(395.43); expect(unitRate(0, 10)).toBeNull(); expect(unitRate(-4, -10)).toBeNull(); expect(unitRate(3, null)).toBeNull()
  })
})

describe('printed product name versus item code', () => {
  const run = (header: string[], row: string[]) => {
    const m = autoMap(header)
    return extractLines({ rows: [header, row], headerIdx: 0, map: m, dateOrder: 'ymd', distributorId: 'd', periodStart: '2026-10-01', periodEnd: '2026-10-31' }).lines[0]
  }
  const H = ['Invoice No', 'Invoice Date', 'Customer Name', 'Item Code', 'Product Name', 'Qty', 'Amount']
  it('with both columns, the printed product is the NAME and the code stays in sku', () => {
    const l = run(H, ['A1', '2026-10-03', 'Some Chemist', 'F0043', 'NEGRIBEST CREAM 60GM', '2', '100'])
    expect(l.sku).toBe('F0043'); expect(l.product_raw).toBe('NEGRIBEST CREAM 60GM')
  })
  it('with only a code column, the code is what was printed', () => {
    const l = run(['Invoice No', 'Invoice Date', 'Customer Name', 'Item Code', 'Qty', 'Amount'], ['A1', '2026-10-03', 'Some Chemist', 'F0043', '2', '100'])
    expect(l.product_raw).toBe('F0043')
  })
  it('with only a name column, the name is what was printed', () => {
    const l = run(['Invoice No', 'Invoice Date', 'Customer Name', 'Product Name', 'Qty', 'Amount'], ['A1', '2026-10-03', 'Some Chemist', 'NEGRIBEST CREAM 60GM', '2', '100'])
    expect(l.product_raw).toBe('NEGRIBEST CREAM 60GM')
  })
})
