import { describe, it, expect } from 'vitest'
import { calculate, monthRange, mappingCovers, lineFigures, type LineIn } from '../../lib/settlements/calc'

const L = (id: string, doc_type: LineIn['doc_type'], value: number, collected: number | null = null): LineIn => ({ id, pharmacy_id: 'p1', doc_type, value, collected_value: collected })
const lines = [L('a', 'invoice', 100000, 60000), L('b', 'invoice', 30000, 30000), L('c', 'credit_note', -10000)]

describe('calculation engine', () => {
  it('net base deducts credit notes: (130000-10000) x 5% = 6000', () => {
    const r = calculate({ lines, rule: { business_base: 'net', credit_notes_deducted: true }, percentage: 5, advances: [], otherDeductions: 0 })
    expect(r.gross).toBe(130000); expect(r.returns).toBe(10000)
    expect(r.eligible_business).toBe(120000); expect(r.entitlement).toBe(6000); expect(r.payable).toBe(6000)
  })
  it('net base with credit notes not deducted behaves like gross', () => {
    const r = calculate({ lines, rule: { business_base: 'net', credit_notes_deducted: false }, percentage: 5, advances: [], otherDeductions: 0 })
    expect(r.eligible_business).toBe(130000)
  })
  it('gross base ignores returns', () => {
    expect(calculate({ lines, rule: { business_base: 'gross', credit_notes_deducted: true }, percentage: 10, advances: [], otherDeductions: 0 }).entitlement).toBe(13000)
  })
  it('collections base counts only collected value on invoices', () => {
    const r = calculate({ lines, rule: { business_base: 'collections', credit_notes_deducted: true }, percentage: 10, advances: [], otherDeductions: 0 })
    expect(r.eligible_business).toBe(90000); expect(r.entitlement).toBe(9000)
  })
  it('applies advances oldest first and never beyond the entitlement or the balance', () => {
    const r = calculate({ lines, rule: { business_base: 'net', credit_notes_deducted: true }, percentage: 5,
      advances: [{ id: 'new', balance: 5000, paid_on: '2026-05-01' }, { id: 'old', balance: 2500, paid_on: '2026-01-01' }], otherDeductions: 0 })
    expect(r.advances).toEqual([{ advance_id: 'old', amount: 2500 }, { advance_id: 'new', amount: 3500 }])
    expect(r.advances_applied).toBe(6000); expect(r.payable).toBe(0)
  })
  it('keeps unused advance balance when entitlement is smaller', () => {
    const r = calculate({ lines: [L('x', 'invoice', 1000)], rule: { business_base: 'net', credit_notes_deducted: true }, percentage: 10,
      advances: [{ id: 'a', balance: 5000, paid_on: '2026-01-01' }], otherDeductions: 0 })
    expect(r.entitlement).toBe(100); expect(r.advances).toEqual([{ advance_id: 'a', amount: 100 }]); expect(r.payable).toBe(0)
  })
  it('subtracts manual deductions and warns when payable goes negative', () => {
    const r = calculate({ lines, rule: { business_base: 'net', credit_notes_deducted: true }, percentage: 5, advances: [], otherDeductions: 7000 })
    expect(r.payable).toBe(-1000); expect(r.warnings.join()).toMatch(/negative/)
  })
  it('floors eligible business at zero when returns exceed sales', () => {
    const r = calculate({ lines: [L('a', 'invoice', 100), L('b', 'return', -500)], rule: { business_base: 'net', credit_notes_deducted: true }, percentage: 5, advances: [], otherDeductions: 0 })
    expect(r.eligible_business).toBe(0); expect(r.entitlement).toBe(0)
  })
  it('flags a commitment above the country cap', () => {
    const r = calculate({ lines, rule: { business_base: 'net', credit_notes_deducted: true }, percentage: 12, advances: [], otherDeductions: 0, maxPercentage: 10 })
    expect(r.warnings.join()).toMatch(/cap/)
  })
  it('rounds to cents without drift', () => {
    const r = calculate({ lines: [L('a', 'invoice', 333.33)], rule: { business_base: 'net', credit_notes_deducted: true }, percentage: 7.5, advances: [], otherDeductions: 0 })
    expect(r.entitlement).toBe(25)
  })
  it('per-line figures reconcile with totals', () => {
    const f = lines.map(l => lineFigures(l, { business_base: 'net', credit_notes_deducted: true }))
    expect(f.reduce((s, x) => s + x.eligible, 0)).toBe(120000)
  })
  it('monthRange and mappingCovers', () => {
    expect(monthRange('2026-02')).toEqual({ start: '2026-02-01', end: '2026-02-28' })
    expect(monthRange('2026-13')).toBeNull()
    expect(mappingCovers({ valid_from: '2026-01-01', valid_to: null }, '2026-08-05')).toBe(true)
    expect(mappingCovers({ valid_from: '2026-01-01', valid_to: '2026-06-30' }, '2026-08-05')).toBe(false)
  })
})
