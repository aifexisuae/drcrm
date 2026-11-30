import { describe, it, expect } from 'vitest'
import { propose, proposeAll, aliasesFor, collectUnknown, nameScore } from '../../lib/statements/product-learn'
import { buildProductIndex, extractStockSale, type ProductRef } from '../../lib/statements/stocksale'

const P = (id: string, code: string, name: string, pack: string | null = null, aliases: string[] = []): ProductRef => ({ id, code, name, pack, aliases })
const products = [
  P('1', 'F0082', 'SLC ACNE BAR 100g', '100g'), P('2', 'F0085', 'SLC ACNE GEL 30GM', '30g'), P('3', 'F0084', 'SLC ACNE GEL 10GM', '10g'),
  P('4', 'F0066', 'NEMUS PMT SOAP 75g', '75g'), P('5', 'F0074', 'POVI-10 SOAP 75 g', '75g'), P('6', 'F0015', 'GLOLIP CREAM 10GM', '10g'),
  P('7', 'F0024', 'Minkos Forte Topical Solution  60ML', '60ml'),
]
const ptr: Record<string, number> = { '1': 148.57, '2': 270.51, '3': 99.05, '4': 110.48, '5': 110.48, '6': 254.24, '7': 1285.71 }
const prices = products.map(p => ({ product_id: p.id, valid_from: '2026-04-01', nrv: ptr[p.id] * 0.8, ptr: ptr[p.id] }))
const it_ = (code: string, name: string, qty: number, value: number) => ({ code, name, qty, value, lines: 1 })

describe('product learning', () => {
  it('ties a short distributor name to the right product when name and price agree', () => {
    const r = propose(it_('350032', 'SLC ACNE BAR', 94, 13931), products, prices, '2026-10-31')
    expect(r.confidence).toBe('confident'); expect(r.product?.code).toBe('F0082')
  })
  it('uses the unit price to tell pack sizes apart', () => {
    const r = propose(it_('350068', 'SLC ACNE GEL', 13, 3454), products, prices, '2026-10-31')
    expect(r.product?.code).toBe('F0085')
  })
  it('does not call it confident when the price is far off', () => {
    const r = propose(it_('350115', 'MINKOS FORTE SOLUTION', 3, 3212), products, prices, '2026-10-31')
    expect(r.confidence).toBe('check')
  })
  it('offers a lead, never a confident match, when only the price agrees', () => {
    const r = propose(it_('350124', 'NEMUS LIP BALM', 3, 762.72), products, prices, '2026-10-31')
    expect(r.confidence).toBe('check'); expect(r.product?.code).toBe('F0015')
  })
  it('is not confident when two products fit equally (same price, similar name)', () => {
    const twins = [P('a', 'F1', 'SLC ACNE GEL 30GM'), P('b', 'F2', 'SLC ACNE GEL 30 GM')]
    const tp = twins.map(p => ({ product_id: p.id, valid_from: '2026-04-01', nrv: 200, ptr: 270.51 }))
    const r = propose(it_('X1', 'SLC ACNE GEL', 10, 2705.1), twins, tp, '2026-10-31')
    expect(r.confidence).toBe('probable')
  })
  it('never proposes without a printed value to check against', () => {
    expect(propose(it_('350032', 'SLC ACNE BAR', 94, 0), products, prices, '2026-10-31').confidence).toBe('check')
  })
  it('adds the printed name (never the distributor’s code) as an alias, unless another product already uses it', () => {
    const pr = propose(it_('350032', 'SLC ACNE BAR', 94, 13931), products, prices, '2026-10-31')
    expect(aliasesFor(pr, products)).toEqual(['SLC ACNE BAR'])
    const taken = [...products.slice(1), P('1', 'F0082', 'SLC ACNE BAR 100g', '100g'), P('9', 'F9999', 'OTHER', null, ['350032'])]
    expect(aliasesFor(pr, taken)).toEqual(['SLC ACNE BAR'])
  })
  it('collects unknown products across rows and sums them', () => {
    const rows = [['code', 'name', 'qty', 'val'], ['350032', 'SLC ACNE BAR', '4', '594.28'], ['350032', 'SLC ACNE BAR', '6', '891.42'], ['', 'Total', '10', '1485']]
    const idx = buildProductIndex(products)
    const u = collectUnknown({ rows, headerIdx: 0, map: { product_code: 0, product: 1, sale_qty: 2, value: 3 }, known: (c, n, p) => !!((c ? idx.find(c) : null) ?? idx.find(n, p || null)) })
    expect(u).toHaveLength(1); expect(u[0].qty).toBe(10); expect(u[0].value).toBeCloseTo(1485.7, 1)
  })
  it('after the alias is added the statement extracts', () => {
    const rows = [['Chemist', 'Product Code', 'Product', 'Sale Qty', 'Sale Value'], ['A PHARMA', '350032', 'SLC ACNE BAR', '2', '297.14']]
    const map = { pharmacy_name: 0, product_code: 1, product: 2, sale_qty: 3, value: 4 }
    const args = { rows, headerIdx: 0, map, distributorId: 'd', periodStart: '2026-10-01', periodEnd: '2026-10-31', prices, basis: 'ptr' as const }
    expect(extractStockSale({ ...args, products }).problem.unknown).toHaveLength(1)
    const learnt = products.map(p => (p.id === '1' ? { ...p, aliases: ['SLC ACNE BAR', '350032'] } : p))
    const r = extractStockSale({ ...args, products: learnt })
    expect(r.problem.unknown).toHaveLength(0); expect(r.lines[0].sku).toBe('F0082')
  })
  it('scores names sensibly', () => { expect(nameScore('N SWET POWDER 125GM', 'N SWET POWDER 125G')).toBeGreaterThan(0.9); expect(nameScore('PMT SOAP', 'ALOCERENE CREAM')).toBeLessThan(0.55) })
  it('proposeAll keeps order', () => { expect(proposeAll([it_('a', 'SLC ACNE BAR', 1, 148.57)], products, prices, '2026-10-31')).toHaveLength(1) })
})

import { parseMeasures, packCompare, scoreCandidate, DEFAULT_SCORE_CONFIG } from '../../lib/statements/product-score'
describe('product scoring (name 45 / price 40 / pack 15)', () => {
  it('reads strengths and sizes', () => {
    expect(parseMeasures('ACNE GEL 30GM')).toEqual([{ dim: 'mass', value: 30 }])
    expect(parseMeasures('Solution 60 ML')[0]).toEqual({ dim: 'volume', value: 60 })
    expect(parseMeasures('TAB 500mg')[0].value).toBeCloseTo(0.5)
  })
  it('compares packs: match, conflict, or nothing printed', () => {
    expect(packCompare('SLC ACNE GEL 30G', 'SLC ACNE GEL 30GM')).toBe('match')
    expect(packCompare('SLC ACNE GEL 10G', 'SLC ACNE GEL 30GM')).toBe('conflict')
    expect(packCompare('SLC ACNE GEL', 'SLC ACNE GEL 30GM')).toBe('none')
  })
  it('a printed size that contradicts the product blocks the match even if name and price fit', () => {
    const r = propose({ ...it_('X', 'SLC ACNE GEL 10GM', 10, 2705.1) }, [P('2', 'F0085', 'SLC ACNE GEL 30GM', '30g')], [{ product_id: '2', valid_from: '2026-04-01', nrv: 200, ptr: 270.51 }], '2026-10-31')
    expect(r.confidence).toBe('check'); expect(r.pack).toBe('conflict')
  })
  it('same description, different packs: the unit price picks the variant', () => {
    const r = propose(it_('Z', 'SLC ACNE GEL', 10, 990.5), products, prices, '2026-10-31')
    expect(r.product?.code).toBe('F0084')
  })
  it('missing evidence earns no credit: strict mode cannot reach auto without a printed pack', () => {
    const strict = { ...DEFAULT_SCORE_CONFIG, packOptional: false }
    const s = scoreCandidate({ nameEvidence: 0.97, diffPct: 0, printedPack: '', productPack: '100g' }, strict)
    expect(s.score).toBeLessThan(95)
    expect(scoreCandidate({ nameEvidence: 0.97, diffPct: 0, printedPack: '100g', productPack: '100g' }, strict).score).toBeGreaterThanOrEqual(95)
  })
  it('price bands: 0-2 strong, 2-5 acceptable, 5-10 review, over 10 exception', () => {
    const b = (d: number) => scoreCandidate({ nameEvidence: 0.97, diffPct: d, printedPack: '', productPack: '' }).priceBand
    expect([b(1), b(3), b(7), b(12)]).toEqual(['strong', 'ok', 'review', 'exception'])
  })
  it('a price more than 10% off is never applied', () => {
    expect(propose(it_('Q', 'SLC ACNE BAR', 10, 2000), products, prices, '2026-10-31').confidence).toBe('check')
  })
})
