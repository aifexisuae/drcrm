import { describe, it, expect } from 'vitest'
import { byChemist, compareWithPrevious, printedTotalResult, verifyStatement, type VerifyInput } from '@/lib/statements/verify'

const cat = (l: number, v: number, c = 1) => ({ lines: l, chemists: c, value: v })
const base = (o: Partial<VerifyInput> = {}): VerifyInput => ({
  fmt: n => String(Math.round(n)), rowCount: 10, allLines: 10, heldBack: 0, ledgerLines: 10,
  categories: { commissionable: cat(6, 600, 3), no_doctor: cat(1, 100), floating: cat(3, 300), no_product: cat(0, 0, 0) },
  noQuantity: 0, counts: { skipped: 0, repeated: 0, alreadyImported: 0, readNote: 'The rows add up to 1000.00 and the statement prints a total of 1000.00: they match.' },
  weak: { lines: 0, value: 0, chemists: 0, names: [] }, compare: null, prevLabel: 'last month', ...o,
})
const st = (v: ReturnType<typeof verifyStatement>, k: string) => v.checks.find(c => c.key === k)!.state

describe('printed total from the read note', () => {
  it('reads a match, a mismatch and silence', () => {
    expect(printedTotalResult('The rows add up to 173,950.62 and the statement prints a total of 173,950.62: they match.')).toMatchObject({ state: 'match', printed: 173950.62 })
    expect(printedTotalResult('The rows add up to 100.00 but the statement prints a total of 250.00, so rows may be missing or wrong.')).toMatchObject({ state: 'mismatch', rows: 100, printed: 250 })
    expect(printedTotalResult('Read directly from the PDF (no AI): 50 lines, total 10.00, which matches the total printed on the report.')).toEqual({ state: 'match' })
    expect(printedTotalResult('Read from the PDF with AI as product lines: 10 row(s) kept.')).toBeNull()
    expect(printedTotalResult(null)).toBeNull()
  })
})

describe('verifyStatement', () => {
  it('a clean statement has no warnings', () => {
    const v = verifyStatement(base())
    expect(v.warnings).toBe(0)
    expect(st(v, 'total')).toBe('ok')
  })
  it('flags a total that does not match, lost rows, missing quantity, weak matches and held lines', () => {
    const v = verifyStatement(base({
      rowCount: 12, noQuantity: 2, heldBack: 3, ledgerLines: 7,
      counts: { skipped: 1, readNote: 'The rows add up to 900.00 but the statement prints a total of 1000.00, so rows may be missing or wrong.' },
      weak: { lines: 4, value: 400, chemists: 2, names: ['Shree Medicals', 'Om Pharma'] },
    }))
    for (const k of ['count', 'total', 'dropped', 'qty', 'weak', 'held']) expect(st(v, k)).toBe('warn')
    expect(v.checks.find(c => c.key === 'weak')!.detail).toContain('Shree Medicals')
  })
  it('says so when the total was never recorded', () => {
    expect(st(verifyStatement(base({ counts: null })), 'total')).toBe('info')
  })
})

describe('against the period before', () => {
  const mk = (rows: [string, number][]) => byChemist(rows.map(([n, v]) => ({ pharmacy_id: n, pharmacy_name_raw: n, value: v })))
  it('lists chemists that disappeared, new ones and big swings', () => {
    const c = compareWithPrevious(mk([['A', 100], ['C', 400], ['D', 50]]), mk([['A', 100], ['B', 300], ['C', 100]]))
    expect(c.missing.map(m => m.name)).toEqual(['B'])
    expect(c.newChemists).toBe(1)
    expect(c.swings.map(s => s.name)).toEqual(['C'])
    expect(c.changePct).toBeCloseTo(10, 1)
  })
  it('stays quiet when nothing moved', () => {
    const m = mk([['A', 100], ['B', 100]])
    const v = verifyStatement(base({ compare: compareWithPrevious(m, m) }))
    expect(st(v, 'history')).toBe('ok')
  })
  it('warns on a large drop in total', () => {
    const v = verifyStatement(base({ compare: compareWithPrevious(mk([['A', 100]]), mk([['A', 300]])) }))
    expect(st(v, 'history')).toBe('warn')
  })
  it('without an earlier statement it only informs', () => {
    expect(st(verifyStatement(base()), 'history')).toBe('info')
  })
})
