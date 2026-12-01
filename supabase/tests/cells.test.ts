import { describe, it, expect, vi } from 'vitest'
vi.mock('server-only', () => ({}))
import { runCellProfile, validateCellProfile, matchesProfile, toIsoDate, cellRowsToCsv, suggestColumns, type CellProfile, type Run } from '../../lib/statements/cells'

// A different distributor: one customer column on every line, no chemist headings, dates like 05/10/26, one total row.
const flat: CellProfile = {
  v: 2, type: 'cells', name: 'Flat sales register', detect: ['sales\\s*register', 'bill\\s*no'],
  columns: [{ field: 'invoice', from: 0, to: 60 }, { field: 'date', from: 60, to: 120 }, { field: 'customer', from: 120, to: 300 }, { field: 'qty', from: 300, to: 340 }, { field: 'value', from: 340, to: 420 }],
  grand: '^grand\\s*total', checks: [{ field: 'value', from: 340, to: 420 }],
}
const row = (y: number, inv: string, d: string, c: string, q: string, v: string): Run[] => [{ x: 5, y, s: inv }, { x: 65, y, s: d }, { x: 125, y, s: c }, { x: 310, y, s: q }, { x: 350, y, s: v }]
const head: Run[] = [{ x: 5, y: 700, s: 'SALES REGISTER' }, { x: 5, y: 680, s: 'Bill No' }, { x: 65, y: 680, s: 'Date' }, { x: 125, y: 680, s: 'Customer' }, { x: 310, y: 680, s: 'Qty' }, { x: 350, y: 680, s: 'Value' }]
const page1 = [...head, ...row(660, 'B-1', '05/10/26', 'CITY MEDICALS', '2', '1,200.50'), ...row(640, 'B-2', '06/10/26', 'GREEN CHEMIST', '1', '300.00')]
const page2 = [...row(660, 'B-3', '07/10/26', 'CITY MEDICALS', '4', '99.50'), { x: 5, y: 600, s: 'Grand Total' }, { x: 350, y: 600, s: '1,600.00' }]

describe('cell layouts', () => {
  it('reads a different layout across pages and proves it against the Grand Total', () => {
    const r = runCellProfile([page1, page2], flat)
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.rows).toHaveLength(3)
      expect(r.rows[0]).toMatchObject({ invoice_ref: 'B-1', date: '2026-10-05', customer: 'CITY MEDICALS', qty: 2, value: 1200.5 })
      expect(r.total).toBe(1600)
      expect(cellRowsToCsv(r.rows).split('\r\n')[1]).toBe('B-1,2026-10-05,CITY MEDICALS,,,2,1200.50,,')  // no extra columns when the layout has none
    }
  })
  it('refuses when the lines do not add up to the printed total, saying by how much', () => {
    const bad = page2.map(c => (c.s === '1,600.00' ? { ...c, s: '1,700.00' } : c))
    const r = runCellProfile([page1, bad], flat)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toMatch(/1600\.00.*1700\.00/)
  })
  it('refuses when a line is dropped (its date cannot be read), because the total no longer matches', () => {
    const bad = page1.map(c => (c.s === '06/10/26' ? { ...c, s: 'n/a' } : c))
    expect(runCellProfile([bad, page2], flat).ok).toBe(false)
  })
  it('refuses a file with no Grand Total', () => {
    expect(runCellProfile([page1], flat).ok).toBe(false)
  })
  it('detects the layout from the report text', () => {
    expect(matchesProfile('Sales Register  Bill No  Date', flat)).toBe(true)
    expect(matchesProfile('Area Wise Sales Report', flat)).toBe(false)
  })
  it('validates a layout before it is saved', () => {
    expect(validateCellProfile(flat).ok).toBe(true)
    expect(validateCellProfile({ ...flat, columns: flat.columns.filter(c => c.field !== 'value') }).ok).toBe(false)
    expect(validateCellProfile({ ...flat, columns: flat.columns.filter(c => c.field !== 'customer') }).ok).toBe(false)
    expect(validateCellProfile({ ...flat, grand: '(a+)+$' }).ok).toBe(false)
    expect(validateCellProfile({ ...flat, checks: [] }).ok).toBe(false)
    expect(validateCellProfile({ ...flat, detect: [] }).ok).toBe(false)
    expect(validateCellProfile({ type: 'cells' }).ok).toBe(false)
  })
  it('reads the usual date styles', () => {
    expect(toIsoDate('03-10-2026')).toBe('2026-10-03')
    expect(toIsoDate('3/10/26')).toBe('2026-10-03')
    expect(toIsoDate('2026-10-03')).toBe('2026-10-03')
    expect(toIsoDate('03-Oct-26')).toBe('2026-10-03')
    expect(toIsoDate('Inv. Date')).toBe('')
    expect(toIsoDate('31-02-2026')).toBe('')
  })
  it('suggests column titles from the heading row, to pre-fill the mapping screen', () => {
    const s = suggestColumns(head)
    expect(s?.titles.map(t => t.field)).toEqual([null, 'date', 'customer', 'qty', 'value'].map((f, i) => (i === 0 ? 'invoice' : f)))
  })
})
