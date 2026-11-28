import { describe, it, expect } from 'vitest'
import { parseRsmStockSale, looksLikeRsm, rsmToCsv } from '../../lib/statements/rsm'
import { autoMapSs, detectSsHeader, extractStockSale, missingSs, type ProductRef } from '../../lib/statements/stocksale'

// Invented data in the layout of a distributor's "Companywise Customerwise Report" as the app's PDF reader returns it.
const HEAD = 'DEMO DISTRIBUTORS PVT LTD\nCompanywise Customerwise Report From date 01-Oct-26 to date 31-Oct-26\nTOWN,B\nItem Sale Qty Sch.Qty. Sal Val\nCompany: 1135 NEMUS PHARMA-PHARMA'
const FOOT = 'Report Date : 04-Nov-26 14:44:56 Page 1 of 2'
const doc = (body: string, total: string) => `${HEAD}\n${body}\nTotal Sale Value : ${total}\n${FOOT}`

const BODY = [
  'ALPHA PHARMA MAIN ROAD,TOWN 100001', '350032 SLC ACNE BAR 4 0 594.28', '594.28',
  'BETA MEDICALS & GENERAL STORESNEAR BUS STAND100002', '350077 N SWET POWDER 125GM 5 1 742.85', '350032 SLC ACNE BAR 2 0 297.14', '1039.99',
  'GAMMA STORES HEBBUR 100003', '350063 N SWET SOAP 21 3 1993.32', FOOT, 'DEMO DISTRIBUTORS PVT LTD', HEAD.split('\n').slice(1).join('\n'),
  'GAMMA STORES HEBBUR 100003', '350001 POVI 10 OINT 10 2 914.30', '2907.62',
].join('\n')
const TOTAL = (594.28 + 1039.99 + 2907.62).toFixed(2)

describe('direct reader for the Companywise Customerwise layout', () => {
  it('recognises the layout and reads every line, proving subtotals and the grand total', () => {
    expect(looksLikeRsm(doc(BODY, TOTAL))).toBe(true)
    const r = parseRsmStockSale(doc(BODY, TOTAL))
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.rows).toHaveLength(5)
    expect(r.chemists).toBe(3)
    expect(r.total).toBe(4541.89)
    expect(r.company).toBe('NEMUS PHARMA-PHARMA')
    expect(r.rows[1]).toMatchObject({ chemist: 'BETA MEDICALS & GENERAL STORESNEAR BUS STAND', chemist_code: '100002', product_code: '350077', sale_qty: 5, free_qty: 1, value: 742.85 })
  })
  it('keeps a chemist whose lines run over a page break as one chemist', () => {
    const r = parseRsmStockSale(doc(BODY, TOTAL))
    if (!r.ok) throw new Error(r.reason)
    expect(r.rows.filter(x => x.chemist_code === '100003')).toHaveLength(2)
  })
  it('refuses when the printed total does not match the lines', () => {
    const r = parseRsmStockSale(doc(BODY, '4541.88'))
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toMatch(/printed total/)
  })
  it('refuses when a chemist subtotal does not match its lines', () => {
    const r = parseRsmStockSale(doc(BODY.replace('1039.99', '1039.90'), TOTAL))
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toMatch(/subtotal/)
  })
  it('refuses a product line with no chemist above it, and text that is not this layout', () => {
    expect(parseRsmStockSale(doc('350032 SLC ACNE BAR 4 0 594.28', '594.28')).ok).toBe(false)
    expect(parseRsmStockSale('just some text').ok).toBe(false)
  })
  it('writes a CSV the stock-and-sale mapper understands, with the distributor code kept in the chemist text', () => {
    const r = parseRsmStockSale(doc(BODY, TOTAL))
    if (!r.ok) throw new Error(r.reason)
    const first = rsmToCsv(r.rows).split('\r\n')[0].split(',')
    const map = autoMapSs(first)
    expect(map).toMatchObject({ pharmacy_name: 0, product_code: 1, product: 2, sale_qty: 3, free_qty: 4, value: 5 })
    expect(missingSs(map, 'statement')).toEqual([])
    expect(rsmToCsv(r.rows)).toContain('"ALPHA PHARMA MAIN ROAD,TOWN 100001",350032,SLC ACNE BAR,4,0,594.28')
  })
})

describe('"statement" value basis', () => {
  const prods: ProductRef[] = [
    { id: 'p1', code: '350032', name: 'SLC ACNE BAR', pack: null, aliases: [] },
    { id: 'p2', code: '350077', name: 'N SWET POWDER 125GM', pack: null, aliases: [] },
  ]
  const rows: unknown[][] = [
    ['Chemist', 'Product Code', 'Product', 'Sale Qty', 'Free Qty', 'Sale Value'],
    ['BETA 100002', '350077', 'N SWET POWDER 125GM', 5, 1, '742.85'],
    ['BETA 100002', '350032', 'SLC ACNE BAR', 2, 0, '297.14'],
    ['BETA 100002', '350032', 'SLC ACNE BAR', 1, 0, '148.57'],
  ]
  const run = (r = rows, products = prods, prices: { product_id: string; valid_from: string; nrv: number; ptr: number }[] = []) => {
    const h = detectSsHeader(r.map(x => x.map(String)))
    return extractStockSale({ rows: r, headerIdx: h, map: autoMapSs(r[h].map(String)), distributorId: 'd1', periodStart: '2026-10-01', periodEnd: '2026-10-31', products, prices, basis: 'statement' })
  }
  it('counts the printed value, adds repeated chemist + product lines, and needs no price', () => {
    const r = run()
    expect(r.problem).toEqual({ unknown: [], noPrice: [], unknownDetail: {} })
    const bar = r.lines.find(l => l.line_ref === '350032')!
    expect(bar.value).toBe(445.71)
    expect(bar.quantity).toBe(3)
    expect(bar.ptr_value).toBeNull()
    expect(r.lines.find(l => l.line_ref === '350077')!.free_quantity).toBe(1)
  })
  it('shows PTR and NRV beside the printed value when a price is in force', () => {
    const r = run(rows, prods, [{ product_id: 'p2', valid_from: '2000-01-01', nrv: 100, ptr: 120 }])
    const l = r.lines.find(x => x.line_ref === '350077')!
    expect(l.value).toBe(742.85)
    expect(l.ptr_value).toBe(600)
    expect(l.nrv_value).toBe(500)
  })
  it('still refuses a product that is not in the product list', () => {
    const r = run(rows, [prods[0]])
    expect(r.problem.unknown).toEqual(['350077 N SWET POWDER 125GM'])
  })
  it('matches a product by its code first, then by name', () => {
    const r = run([rows[0], ['BETA 100002', 'ZZZ999', 'SLC ACNE BAR', 1, 0, '10.00']])
    expect(r.problem.unknown).toEqual([])
    expect(r.lines[0].line_ref).toBe('350032')
  })
  it('needs the value column mapped', () => {
    expect(missingSs(autoMapSs(['Chemist', 'Product', 'Sale', 'Free']), 'statement')).toEqual(['value'])
  })
})

describe('page headers between chemists', () => {
  it('does not glue the company name and address printed at the top of a page onto the next chemist', () => {
    const body = ['ALPHA PHARMA MAIN ROAD,TOWN 100001', '350032 SLC ACNE BAR 4 0 594.28', '594.28', FOOT, HEAD, 'BETA MEDICALS NEAR BUS STAND 100002', '350077 N SWET POWDER 125GM 5 1 742.85', '742.85'].join('\n')
    const r = parseRsmStockSale(`${HEAD}\n${body}\nTotal Sale Value : ${(594.28 + 742.85).toFixed(2)}\n${FOOT}`)
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.rows.map(x => x.chemist)).toEqual(['ALPHA PHARMA MAIN ROAD,TOWN', 'BETA MEDICALS NEAR BUS STAND'])
  })
})
