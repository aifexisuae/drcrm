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
    expect(c.csv).toContain('ABC123-1,2026-11-30,A')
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
