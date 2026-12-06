import { describe, it, expect, vi } from 'vitest'
vi.mock('server-only', () => ({}))
import { suggestDraft } from '../../lib/statements/layout-form'
import type { Run } from '../../lib/statements/cells'

const t = (x: number, y: number, s: string): Run => ({ x, y, s })
const head: Run[] = [t(5, 800, 'ABC DISTRIBUTORS - Invoice Register'), t(5, 780, 'Invoice No'), t(70, 780, 'Date'), t(130, 780, 'Customer'), t(260, 780, 'Product'), t(380, 780, 'Qty'), t(420, 780, 'Rate'), t(470, 780, 'Amount')]
const line = (y: number, inv: string, d: string, c: string, p: string, q: string, r: string, a: string): Run[] => [t(5, y, inv), t(70, y, d), t(130, y, c), t(260, y, p), t(380, y, q), t(420, y, r), t(470, y, a)]
const page: Run[] = [...head, ...line(760, 'M1', '05/09/26', 'City Meds', 'FACE WASH', '2', '100.00', '200.00'), ...line(740, 'M2', '06/09/26', 'Green Chemist', 'CREAM', '1', '300.00', '300.00'), t(420, 700, 'Total'), t(470, 700, '500.00')]

describe('plain Total line', () => {
  it('is found as the printed total and the layout proves itself', () => {
    const s = suggestDraft([page])
    expect(s?.draft.grand).toContain('total')
    expect(s?.draft.checks.length).toBeGreaterThan(0)
    expect(s?.proved).toBe(true)
  })
})
