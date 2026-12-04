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
