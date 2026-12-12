import { describe, it, expect } from 'vitest'
import { verifyUnified } from '../../lib/statements/unified'

// The Ferns "Customerwise Billwise Itemwise" report: the plain PDF text glues Rate + Free + Qty ("247.62" + 1 + 5 = "247.6215").
const glued = ['55898 CANARA PHARA UDUPI,GB PANTH ROAD NEAR UDUPI RESID UDUPI',
  '14/11/2626000730073952 SLC WAT SOLUTION 10ML 247.6215 309.52 1238.10',
  '17/11/2626000730074605 KEYZ SYNDENT BAR 75 GM 75GM 132.20102 165.25 1322.00'].join('\n')
const grid = ['55898 CANARA PHARA UDUPI,GB PANTH ROAD NEAR UDUPI RESID UDUPI',
  '26000730073952 14/11/26 | SLC WAT SOLUTION 10ML 5 1 | 247.62 | 309.52 1238.10',
  '26000730074605 17/11/26 | KEYZ SYNDENT BAR 75 GM 75GM 10 2 | 132.20 | 165.25 1322.00'].join('\n')
const rows = [
  { chemist: 'CANARA PHARA UDUPI', product: 'SLC WAT SOLUTION 10ML', qty: 5, free_qty: 1, rate: 247.62, amount: 1238.1, invoice_ref: '26000730073952' },
  { chemist: 'CANARA PHARA UDUPI', product: 'KEYZ SYNDENT BAR 75 GM', qty: 10, free_qty: 2, rate: 132.2, amount: 1322, invoice_ref: '26000730074605' },
]

describe('columns glued together in the PDF text', () => {
  it('the plain text alone cannot prove qty / free / rate, so they were being blanked', () => {
    const r = verifyUnified(rows, glued)
    expect(r.ok).toHaveLength(2)
    expect(r.ok[0].qty).toBeNull(); expect(r.unproven).toHaveLength(2)
  })
  it('with the column-aware text added, every figure is proven and kept', () => {
    const r = verifyUnified(rows, `${glued}\n${grid}`)
    expect(r.unproven).toHaveLength(0)
    expect(r.ok.map(x => [x.qty, x.free_qty, x.rate])).toEqual([[5, 1, 247.62], [10, 2, 132.2]])
  })
  it('a quantity that is really not on the line is still blanked', () => {
    const r = verifyUnified([{ ...rows[0], qty: 7 }], `${glued}\n${grid}`)
    expect(r.ok[0].qty).toBeNull()
  })
})
