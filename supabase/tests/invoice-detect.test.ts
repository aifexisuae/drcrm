import { describe, it, expect } from 'vitest'
import { looksLikeInvoiceRegister } from '../../lib/statements/invoice-detect'
import { amountIn, suggestColumns, type Run } from '../../lib/statements/cells'

const lines = (n: number) => Array.from({ length: n }, (_, i) => `SPD${3900 + i} 0${(i % 9) + 1}/11/2026 Some Chemist Some Product 10 0 100.00 1,000.00`).join('\n')

describe('invoice register detection', () => {
  it('recognises an invoice listing by its column titles and dated lines', () => {
    expect(looksLikeInvoiceRegister('Inv No Date Customer Product Qty Amount\n' + lines(8))).toBe(true)
  })
  it('does not take a stock-and-sale report for an invoice listing', () => {
    expect(looksLikeInvoiceRegister('Customer : ABC MEDICALS [Code: D1]\nProduct Sale Free Value\nMINOIL 10 1 2,372.90\nCustomer Total : 2,372.90')).toBe(false)
    expect(looksLikeInvoiceRegister('Item Sale Qty Sch. Qty Sale Value\nPERIOD 01/11/2026')).toBe(false)
  })
  it('needs real dated lines, not just a heading', () => {
    expect(looksLikeInvoiceRegister('Inv No Date Customer Amount')).toBe(false)
  })
})

describe('printed total inside its label', () => {
  it('reads the number at the end of a label', () => {
    expect(amountIn('Net value of statement: 420,409.43')).toBeCloseTo(420409.43)
    expect(amountIn('Total sales: 1,285,988.78   Total credit notes: -15,987.19   Net: 1,270,001.59')).toBeCloseTo(1270001.59)
  })
  it('still reads a plain number', () => { expect(amountIn('1,322.04')).toBeCloseTo(1322.04) })
})

describe('suggested columns', () => {
  const t = (s: string, x: number): Run => ({ s, x, y: 500 })
  it('treats a lone Amount column as the value and finds free, rate and scheme', () => {
    const r = suggestColumns([t('Inv No', 6), t('Date', 57), t('Customer', 108), t('Qty', 535), t('Free', 561), t('Rate', 603), t('Sch%', 633), t('Amount', 725)])
    const f = Object.fromEntries(r!.titles.map(x => [x.text, x.field]))
    expect(f).toMatchObject({ Amount: 'value', Free: 'freeqty', Rate: 'rate', 'Sch%': 'scheme', 'Inv No': 'invoice' })
  })
})

import { looksLikeStockSale } from '../../lib/statements/invoice-detect'
import { parseAiRows } from '../../lib/statements/pdf'
import { verifyUnified, shapeOf, unifiedToCsv } from '../../lib/statements/unified'

describe('stock and sale detection', () => {
  it('recognises customer blocks with Sale / Free / Value columns', () => {
    const t = 'Product Sale Free Value\nCustomer : A MEDICALS [Code: D1]\n X 1 0 10.00\n Customer Total : 10.00\nCustomer : B MEDICALS [Code: D2]\n Y 1 0 10.00\n Customer Total : 10.00'
    expect(looksLikeStockSale(t)).toBe(true)
    expect(looksLikeStockSale('Inv No Date Customer Amount\n' + lines(8))).toBe(false)
  })
})

describe('one reading for every statement type', () => {
  const src = 'Prabhu Medical SPD3953 02/11/2026 GLYCONEM-6 30gm 32 5 218.14 6,980.48\nKalon Skin Care Clinic NELOE GEL 100GM 40 5 4,252.00'
  it('keeps rows that match the text, with or without an invoice number or product', () => {
    const rows = parseAiRows('[{"chemist":"Prabhu Medical","product":"GLYCONEM-6 30gm","qty":32,"free_qty":5,"rate":218.14,"amount":6980.48,"invoice_ref":"SPD3953","date":"2026-11-02"},{"chemist":"Kalon Skin Care Clinic","product":"NELOE GEL 100GM","qty":40,"free_qty":5,"amount":4252},{"chemist":"Ghost","product":"X","qty":1,"amount":5}]') as never
    const { ok, rejected } = verifyUnified(rows, src)
    expect(ok.length).toBe(2); expect(rejected[0].why).toContain('Ghost')
  })
  it('works out the shape and fills a missing number and date', () => {
    const inv = [{ chemist: 'A', amount: 100, invoice_ref: 'I1' }, { chemist: 'B', amount: 50, invoice_ref: 'I2' }]
    expect(shapeOf(inv)).toBe('invoice')
    expect(shapeOf([{ chemist: 'A', product: 'P', qty: 2 }])).toBe('product')
    const none = [{ chemist: 'A', amount: 100 }]
    expect(shapeOf(none)).toBe('amount_only')
    const c = unifiedToCsv(none, 'amount_only', { periodEnd: '2026-11-30', key: 'ABC123' })
    expect(c.kind).toBe('invoice'); expect(c.madeRefs).toBe(1); expect(c.datedByMonth).toBe(1)
    expect(c.csv).toMatch(/ABC123-[0-9a-f]{8},2026-11-30,A/)
    expect(unifiedToCsv([{ chemist: 'A', product: 'P', qty: 2, amount: 10, invoice_ref: 'X' }], 'invoice', { periodEnd: '2026-11-30', key: 'K' }).csv).toContain('X,2026-11-30,A,,P,2,10')
    expect(unifiedToCsv([{ chemist: 'A', product: 'P', qty: 2 }], 'product', { periodEnd: '2026-11-30', key: 'K' }).kind).toBe('stock_sale')
  })
})

import { mapFromSaved } from '../../lib/statements/parse'
describe('saved column map', () => {
  it('ignores a map saved only for stock-and-sale reports', () => {
    expect(mapFromSaved(['Inv No', 'Date'], { ss: { headers: { product: 'Product' } } } as never)).toEqual({})
  })
})

import { cellRowsToCsv } from '../../lib/statements/cells'
describe('item column of a code-read statement', () => {
  it('carries the product name when the report prints no product code', () => {
    const row = { invoice_ref: 'I1', date: '2026-11-02', customer: 'Prabhu Medical', chemist_code: '', code: '', product: 'GLYCONEM-6 30gm', packing: '', batch: '', freeqty: '5', scheme: '', rate: '218.14', expiry: '', qty: '32', value: 6980.48, amount: 6980.48 } as never
    expect(cellRowsToCsv([row], 'value').split('\n')[1]).toContain('Prabhu Medical,,GLYCONEM-6 30gm,32,6980.48')
  })
})


import { fingerprint, type URow } from '../../lib/statements/unified'
import { extractLines, autoMap, parseCsv } from '../../lib/statements/parse'

// A03 of the audit: two real lines of one invoice and one product must both survive, and a second import must add nothing.
describe('invoice line identity for AI-read rows', () => {
  const read = (rows: URow[]) => {
    const { csv } = unifiedToCsv(rows, 'invoice', { periodEnd: '2026-11-30', key: 'K' })
    const t = parseCsv(csv)
    return extractLines({ rows: t, headerIdx: 0, map: autoMap(t[0]), dateOrder: 'ymd', distributorId: 'd', periodStart: '2026-11-01', periodEnd: '2026-11-30' })
  }
  const a: URow = { chemist: 'Nirmal', product: 'SLC-12', qty: 6, amount: 642.84, rate: 107.14, invoice_ref: 'FM/410', date: '2026-11-04' }
  const b: URow = { chemist: 'Nirmal', product: 'SLC-12', qty: 4, amount: 428.56, rate: 107.14, invoice_ref: 'FM/410', date: '2026-11-04' }
  it('keeps both lines when one invoice has the same product twice with different quantities', () => {
    const r = read([a, b])
    expect(r.lines.length).toBe(2); expect(r.duplicates.length).toBe(0)
    expect(r.lines.reduce((t, l) => t + l.value, 0)).toBeCloseTo(1071.4, 2)
  })
  it('gives the same identities whatever order the AI returns the rows in, so a second import adds nothing', () => {
    const k1 = read([a, b]).lines.map(l => l.dedupe_key).sort(), k2 = read([b, a]).lines.map(l => l.dedupe_key).sort()
    expect(k2).toEqual(k1)
  })
  it('keeps two identical printed lines of one invoice as two lines, and is stable on a second read', () => {
    const r = read([a, { ...a }])
    expect(r.lines.length).toBe(2); expect(r.duplicates.length).toBe(0)
    expect(new Set(r.lines.map(l => l.dedupe_key)).size).toBe(2)
    expect(read([{ ...a }, a]).lines.map(l => l.dedupe_key).sort()).toEqual(r.lines.map(l => l.dedupe_key).sort())
  })
  it('a product that appears once in its invoice keeps its plain identity, so a corrected statement still replaces it', () => {
    const k1 = read([a]).lines[0].dedupe_key, k2 = read([{ ...a, qty: 7, amount: 750 }]).lines[0].dedupe_key
    expect(k2).toBe(k1)
  })
  it('lines without an invoice number get a made number that does not depend on the order', () => {
    const x: URow = { chemist: 'A', product: 'P', qty: 1, amount: 10 }, y: URow = { chemist: 'B', product: 'P', qty: 2, amount: 20 }
    expect(read([x, y]).lines.map(l => l.invoice_ref).sort()).toEqual(read([y, x]).lines.map(l => l.invoice_ref).sort())
    expect(fingerprint(x)).not.toBe(fingerprint(y))
  })
})

import { unprovenFields, printedGrandTotal } from '../../lib/statements/unified'

// A02 of the audit: the figures of an AI-read row must be printed on that row's own line, not merely somewhere in the document.
describe('row-level proof of AI-read rows', () => {
  const pdf = [
    'FOCUS MEDI SALES  Sales Register',
    'FM/410 04/11/2026 NIRMAL MEDICAL',
    'SLC-12 OINTMENT 30gm 6 0 107.14 642.84',
    'C-MUS LITE TAB 1X10`S -4 0 380.95 -1,523.80',
    'POVI-10 SOLUTION 500ML 6 5 395.43 2,372.58',
    'POVI-10 SOLUTION 500ML 2 0 395.43 790.86',
    'Grand Total 2,283.60',
  ].join('\n')
  const row = (o: Partial<URow>): URow => ({ chemist: 'NIRMAL MEDICAL', invoice_ref: 'FM/410', ...o })

  it('accepts figures printed on the row, including a return, zero free quantity and fractions', () => {
    const rows = [
      row({ product: 'SLC-12 OINTMENT 30gm', qty: 6, free_qty: 0, rate: 107.14, amount: 642.84 }),
      row({ product: 'C-MUS LITE TAB 1X10`S', qty: -4, free_qty: 0, rate: 380.95, amount: -1523.8, doc_type: 'credit_note' }),
    ]
    const r = verifyUnified(rows, pdf)
    expect(r.ok.length).toBe(2); expect(r.unproven.length).toBe(0)
  })
  it('does not accept invented quantity, free quantity and rate: they are emptied and the row is listed', () => {
    const r = verifyUnified([row({ product: 'SLC-12 OINTMENT 30gm', qty: 999, free_qty: 99, rate: 888, amount: 642.84 })], pdf)
    expect(r.ok.length).toBe(1); expect(r.ok[0].qty).toBeNull(); expect(r.ok[0].free_qty).toBeNull(); expect(r.ok[0].rate).toBeNull(); expect(r.ok[0].amount).toBe(642.84)
    expect(r.unproven[0].fields.sort()).toEqual(['free_qty', 'qty', 'rate'])
  })
  it('drops a row whose amount is not on its line, even if the number appears elsewhere in the document', () => {
    const r = verifyUnified([row({ product: 'SLC-12 OINTMENT 30gm', qty: 6, amount: 790.86 })], pdf)   // 790.86 belongs to another line
    expect(r.ok.length).toBe(0); expect(r.rejected[0].why).toMatch(/not printed on the line/)
  })
  it('a number inside the product name does not prove a quantity', () => {
    expect(unprovenFields(row({ product: 'SLC-12 OINTMENT 30gm', qty: 12, amount: 642.84 }), pdf.split('\n')).missing).toEqual(['qty'])
    expect(unprovenFields(row({ product: 'SLC-12 OINTMENT 30gm', qty: 30, amount: 642.84 }), pdf.split('\n')).missing).toEqual(['qty'])
  })
  it('similar rows of one product are each proven by their own line', () => {
    const rows = [row({ product: 'POVI-10 SOLUTION 500ML', qty: 6, free_qty: 5, amount: 2372.58 }), row({ product: 'POVI-10 SOLUTION 500ML', qty: 2, free_qty: 0, amount: 790.86 })]
    const r = verifyUnified(rows, pdf)
    expect(r.ok.length).toBe(2); expect(r.unproven.length).toBe(0)
  })
  it('a product-wise row with no proven quantity is dropped', () => {
    const r = verifyUnified([{ chemist: 'NIRMAL MEDICAL', product: 'SLC-12 OINTMENT 30gm', qty: 999 }], pdf)
    expect(r.ok.length).toBe(0); expect(r.rejected[0].why).toMatch(/quantity/)
  })
  it('reads the printed grand total, for reconciling the rows', () => {
    expect(printedGrandTotal(pdf)).toBe(2283.6)
    expect(printedGrandTotal('no totals here')).toBeNull()
  })
})
