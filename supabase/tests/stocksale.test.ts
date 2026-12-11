import { describe, it, expect } from 'vitest'
import { autoMapSs, detectSsHeader, extractStockSale, missingSs, priceOn, buildProductIndex, priceDate, verifySsRows, type ProductRef, type PriceRow } from '../../lib/statements/stocksale'
import { aggregateProductWise, monthOf } from '../../lib/statements/productwise'
import { compare, parseTheirs } from '../../lib/reconcile'
import { parseTable } from '../../lib/import/rows'

const prods: ProductRef[] = [
  { id: 'p1', code: 'PR-0001', name: 'Alocerene Bar', pack: '100g', aliases: ['Alocerene Bar-100 Gm'] },
  { id: 'p2', code: 'PR-0002', name: 'Glyconem', pack: '30gm', aliases: [] },
]
const prices: PriceRow[] = [
  { product_id: 'p1', valid_from: '2000-01-01', nrv: 100, ptr: 120 },
  { product_id: 'p1', valid_from: '2026-10-01', nrv: 132.79, ptr: 169.49 },
  { product_id: 'p2', valid_from: '2000-01-01', nrv: 200, ptr: 250 },
]
const header = ['Chemist', 'Product', 'Pack', 'Sale', 'Free']
const run = (rows: unknown[][], basis: 'ptr' | 'nrv' = 'ptr') => {
  const h = detectSsHeader(rows.map(r => r.map(String)))
  return extractStockSale({ rows, headerIdx: h, map: autoMapSs(rows[h].map(String)), distributorId: 'd1', periodStart: '2026-10-01', periodEnd: '2026-10-31', products: prods, prices, basis })
}

describe('stock and sale statements', () => {
  it('finds the header and maps the columns', () => {
    const rows = [['Distributor stock and sale'], header, ['Trust Chemist', 'Alocerene Bar', '100g', '90', '18']]
    expect(detectSsHeader(rows.map(r => r.map(String)))).toBe(1)
    expect(missingSs(autoMapSs(header))).toEqual([])
  })
  it('values sale quantity at the price in force on the period end, and keeps free quantity separate', () => {
    const r = run([header, ['Trust Chemist', 'Alocerene Bar', '100g', 90, 18]])
    expect(r.problem).toEqual({ unknown: [], noPrice: [], unknownDetail: {} })
    expect(r.lines).toHaveLength(1)
    const l = r.lines[0]
    expect(l.ptr_value).toBe(15254.1)       // 90 × 169.49 (the October price, not the older one)
    expect(l.nrv_value).toBe(11951.1)       // 90 × 132.79
    expect(l.value).toBe(l.ptr_value)
    expect(l.free_quantity).toBe(18)
    expect(l.quantity).toBe(90)
    expect(l.invoice_ref).toBe('SS-2026-10')
  })
  it('can value at NRV instead', () => {
    expect(run([header, ['Trust Chemist', 'Alocerene Bar', '100g', 90, 18]], 'nrv').lines[0].value).toBe(11951.1)
  })
  it('matches by name, name + pack or alias, never by a code', () => {
    const idx = buildProductIndex(prods)
    expect(idx.find('PR-0001')).toBeNull()   // the app’s own product code is not a way to match a statement
    expect(idx.find('alocerene bar')).toBe('p1')
    expect(idx.find('Glyconem', '30gm')).toBe('p2')
    expect(idx.find('Alocerene Bar-100 Gm')).toBe('p1')
    expect(idx.find('Unknown thing')).toBeNull()
  })
  it('keeps the rows of unknown products as left-out lines (category D) with the chemist, product and quantity, valued 0 when no value is printed', () => {
    const r = run([header, ['Trust Chemist', 'Mystery Cream', '', 4, 1], ['Trust Chemist', 'Mystery Cream', '', 2, 0], ['Other Chemist', 'Alocerene Bar', '100g', 3, 0]])
    expect(r.lines).toHaveLength(1)
    expect(r.leftOut).toHaveLength(1)
    expect(r.leftOut[0]).toMatchObject({ pharmacy_name_raw: 'Trust Chemist', sku: 'Mystery Cream', quantity: 6, free_quantity: 1, product_id: null, value: 0 })
    expect(r.leftOut[0].dedupe_key).toContain('NP:')
  })
  it('reports unknown products and missing prices instead of dropping business', () => {
    const r = run([header, ['A', 'Mystery Cream', '', 5, 0], ['A', 'Glyconem', '30gm', 5, 0]])
    expect(r.problem.unknown).toEqual(['Mystery Cream'])
    expect(r.problem.unknownDetail['Mystery Cream'].rows).toBe(1)   // counted so "leave out" can say what was left out
    expect(r.lines).toHaveLength(1)                                  // the known product is still read
    const early: PriceRow[] = [{ product_id: 'p1', valid_from: '2027-01-01', nrv: 1, ptr: 1 }]
    const h = [header, ['A', 'Alocerene Bar', '100g', 1, 0]]
    const x = extractStockSale({ rows: h, headerIdx: 0, map: autoMapSs(header), distributorId: 'd1', periodStart: '2026-10-01', periodEnd: '2026-10-31', products: prods, prices: early, basis: 'ptr' })
    expect(x.problem.noPrice).toEqual(['PR-0001'])
  })
  it('adds up repeated chemist and product rows and skips total rows', () => {
    const r = run([header, ['A', 'Glyconem', '30gm', 10, 1], ['A', 'Glyconem', '30gm', 5, 0], ['Total', '', '', 15, 1]])
    expect(r.lines).toHaveLength(1)
    expect(r.lines[0].quantity).toBe(15)
    expect(r.lines[0].free_quantity).toBe(1)
  })
  it('treats negative sale quantity as a return with a negative value', () => {
    const l = run([header, ['A', 'Glyconem', '30gm', -2, 0]]).lines[0]
    expect(l.doc_type).toBe('return')
    expect(l.value).toBe(-500)
  })
  it('picks the right price version by date', () => {
    expect(priceOn(prices, 'p1', '2026-09-30')?.ptr).toBe(120)
    expect(priceOn(prices, 'p1', '2026-10-01')?.ptr).toBe(169.49)
    expect(priceOn(prices, 'p9', '2026-10-01')).toBeNull()
  })
  it('price date: blank means always; bad dates are refused', () => {
    expect(priceDate('')).toBe('2000-01-01')
    expect(priceDate('01/10/2026')).toBe('2026-10-01')
    expect(priceDate('31/02/2026')).toBeNull()
  })
  it('rejects PDF rows whose product or chemist is not in the PDF text', () => {
    const text = 'Trust Chemist  Alocerene Bar 100g 90 18'
    const r = verifySsRows([{ pharmacy_name: 'Trust Chemist', product: 'Alocerene Bar', sale_qty: 90 }, { pharmacy_name: 'Trust Chemist', product: 'Made Up', sale_qty: 5 }], text)
    expect(r.ok).toHaveLength(1)
    expect(r.rejected[0].why).toMatch(/not in the PDF/)
  })
})

describe('product-wise aggregation', () => {
  it('groups by product, chemist and distributor and totals', () => {
    const a = aggregateProductWise([
      { product_id: 'p1', pharmacy_id: 'h1', distributor_id: 'd1', quantity: 10, free_quantity: 2, ptr_value: 100, nrv_value: 80 },
      { product_id: 'p1', pharmacy_id: 'h1', distributor_id: 'd1', quantity: 5, free_quantity: 1, ptr_value: 50, nrv_value: 40 },
      { product_id: null, pharmacy_id: 'h1', distributor_id: 'd1', quantity: 99, free_quantity: 0, ptr_value: 999, nrv_value: 999 },
    ])
    expect(a.rows).toHaveLength(1)
    expect(a.totals).toEqual({ sale: 15, free: 3, ptr: 150, nrv: 120, value: 0 })
  })
  it('finds the month of a date', () => { expect(monthOf('2026-02-14')).toEqual({ from: '2026-02-01', to: '2026-02-28' }) })
})

describe('products import spec', () => {
  it('reads code, name, pack, NRV, PTR and a valid-from date', () => {
    const t = parseTable('products', [['Code', 'Name', 'Pack', 'NRV', 'PTR', 'Valid from'], ['PR-1', 'Alocerene Bar', '100g', '132.79', '169.49', '2026-10-01'], ['', '', '', '', '', ''], ['PR-2', 'X', '', '', '10', '']])
    expect(t.fatal).toBeUndefined()
    expect(t.rows).toHaveLength(2)   // NRV and PTR are optional columns; a half-filled price is rejected when the file is imported
  })
  it('doctors file accepts Scheme and Place', () => {
    const t = parseTable('doctors', [['Dr Code', 'Doctor name', 'Place', 'HQ', 'Scheme'], ['DR-9', 'Dr Priyanka Bairgend', 'Bagalkot', 'Bengaluru', '10+2']])
    expect(t.rows[0].v.territory).toBe('Bagalkot')
    expect(t.rows[0].v.scheme).toBe('10+2')
  })
})

describe('reconciliation', () => {
  it('reads a sheet with a doctor code and an amount', () => {
    const t = parseTheirs([['Dr Code', 'Doctor', 'PTR value'], ['DR-1', 'A', '89,538'], ['DR-2', 'B', 'x'], ['Total', '', '1']])
    expect(t.rows).toEqual([{ row: 2, code: 'DR-1', amount: 89538 }])
    expect(t.errors).toHaveLength(1)
  })
  it('classifies match, differs, only in sheet, only in application', () => {
    const r = compare(
      [{ row: 2, code: 'DR-1', amount: 100 }, { row: 3, code: 'DR-2', amount: 200 }, { row: 4, code: 'DR-9', amount: 50 }],
      [{ code: 'DR-1', name: 'A', amount: 100.5 }, { code: 'DR-2', name: 'B', amount: 150 }, { code: 'DR-3', name: 'C', amount: 75 }, { code: 'DR-4', name: 'D', amount: 0 }], 1)
    const by = Object.fromEntries(r.lines.map(l => [l.code, l.status]))
    expect(by).toEqual({ 'DR-1': 'match', 'DR-2': 'differs', 'DR-9': 'only_theirs', 'DR-3': 'only_app' })
    expect(r.lines.find(l => l.code === 'DR-2')?.diff).toBe(-50)
    expect(r.summary).toEqual({ match: 1, differs: 1, only_theirs: 1, only_app: 1 })
  })
  it('stops when the columns are missing', () => { expect(parseTheirs([['a', 'b'], [1, 2]]).fatal).toMatch(/Doctor code/) })
})
