import { describe, it, expect } from 'vitest'
import { ownsLine, type MapIn } from '../../lib/settlements/calc'
import { parseClearedTill, parseTable } from '../../lib/import/rows'

const m = (doctor_id: string, product_id: string | null, over: Partial<MapIn> = {}): MapIn => ({ doctor_id, pharmacy_id: 'P', product_id, valid_from: '2026-01-01', valid_to: null, ...over })
const line = (product_id: string | null, txn_date = '2026-10-31') => ({ pharmacy_id: 'P', product_id, txn_date })

describe('who owns a line at a shared chemist', () => {
  it('a general mapping owns every product', () => {
    expect(ownsLine('A', line('x'), [m('A', null)])).toBe(true)
  })
  it('a product mapping owns only that product', () => {
    expect(ownsLine('A', line('x'), [m('A', 'x')])).toBe(true)
    expect(ownsLine('A', line('y'), [m('A', 'x')])).toBe(false)
  })
  it('a product named on another doctor is theirs, the rest stays with the general doctor', () => {
    const maps = [m('A', null), m('B', 'x')]
    expect(ownsLine('A', line('x'), maps)).toBe(false)
    expect(ownsLine('B', line('x'), maps)).toBe(true)
    expect(ownsLine('A', line('y'), maps)).toBe(true)
    expect(ownsLine('B', line('y'), maps)).toBe(false)
  })
  it('respects the mapping dates', () => {
    expect(ownsLine('A', line('x', '2025-12-31'), [m('A', null)])).toBe(false)
    expect(ownsLine('A', line('x', '2026-11-01'), [m('A', null, { valid_to: '2026-10-31' })])).toBe(false)
  })
  it('a doctor with no mapping owns nothing', () => {
    expect(ownsLine('C', line('x'), [m('A', null)])).toBe(false)
  })
})

describe('cleared till', () => {
  it('reads months and dates as month end', () => {
    expect(parseClearedTill('2026-09')).toBe('2026-09-30')
    expect(parseClearedTill('09/2026')).toBe('2026-09-30')
    expect(parseClearedTill('Sep-2026')).toBe('2026-09-30')
    expect(parseClearedTill('Feb 2028')).toBe('2028-02-29')
    expect(parseClearedTill('30/09/2026')).toBe('2026-09-30')
    expect(parseClearedTill('nonsense')).toBeNull()
  })
  it('doctor import carries the column and mapping import carries the product', () => {
    const d = parseTable('doctors', [['Doctor code', 'Name', 'Territory', 'HQ', 'Cleared till'], ['D1', 'Dr A', 'Z', 'H', 'Sep-2026']])
    expect(d.rows[0].v.cleared_till).toBe('Sep-2026')
    const mp = parseTable('mappings', [['Doctor code', 'Pharmacy code', 'Product code', 'Valid from'], ['D1', 'P1', 'PR-1', '2026-10-01']])
    expect(mp.rows[0].v.product_code).toBe('PR-1')
  })
})
