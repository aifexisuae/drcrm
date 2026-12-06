import { describe, it, expect, vi } from 'vitest'
vi.mock('server-only', () => ({}))
import { suggestDraft, testDraft } from '../../lib/statements/layout-form'
import { cellRowsToStockCsv, isStockProfile, type Run } from '../../lib/statements/cells'

const t = (x: number, y: number, s: string): Run => ({ x, y, s })
const head: Run[] = [t(5, 800, 'FOCUS MEDI - Stock and Sale'), t(5, 780, 'Chemist'), t(150, 780, 'Product'), t(300, 780, 'Qty'), t(340, 780, 'Free'), t(380, 780, 'Rate'), t(430, 780, 'Value')]
const line = (y: number, c: string, p: string, q: string, f: string, r: string, v: string): Run[] => [t(5, y, c), t(150, y, p), t(300, y, q), t(340, y, f), t(380, y, r), t(430, y, v)]
const page: Run[] = [...head, ...line(760, 'City Meds', 'FACE WASH', '2', '0', '100.00', '200.00'), ...line(740, 'Green Chemist', 'CREAM', '3', '1', '100.00', '300.00'), t(380, 700, 'Total'), t(430, 700, '500.00')]

describe('stock and sale PDF read by position', () => {
  it('proves itself against the printed total without invoice number or date', () => {
    const s = suggestDraft([page])
    expect(s?.proved).toBe(true)
    const t2 = testDraft([page], s!.draft)
    expect(t2.ok).toBe(true)
    if (t2.ok) {
      expect(isStockProfile(t2.profile)).toBe(true)
      expect(t2.result.rows).toHaveLength(2)
      const csv = cellRowsToStockCsv(t2.result.rows)
      expect(csv.split('\r\n')[0]).toBe('Chemist,Product Code,Product,Sale Qty,Free Qty,Sale Value')
      expect(csv).toContain('Green Chemist')
    }
  })
  it('is not accepted when the total does not add up', () => {
    const bad = page.map(r => (r.s === '500.00' ? { ...r, s: '999.00' } : r))
    const s = suggestDraft([bad])
    expect(s?.proved).toBe(false)
  })
})
