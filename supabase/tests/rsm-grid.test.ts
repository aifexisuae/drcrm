import { describe, it, expect } from 'vitest'
import { parseRsmGrid } from '../../lib/statements/rsm'

const head = ['MAHAVEER MEDI-SALES PVT.LTD.', 'Companywise Customerwise Report From date 01-Oct-26 to date 31-Oct-26', 'Item Sale Qty Sch.Qty. Sch Disc | Sal Val', 'Company: 14933 NEMUS PHARMA']
const body = [
  '10-PLAZZA HEALTH PRIVATE LIMITED DP1165 8017486063 6363869662 GARVEBHAVIPALYA',
  'I01893 SLC FACE WASH 60GM 2 | 0 0 | 685.72', '0 | 685.72',
  'AAVIKOVA MEDICINES&COSMETICS DA080 NSS 9880305030',
  'I03635 SLC ACNE GEL 1 | 0 0 | 270.51', 'I02137 PMT SOAP 1 | 0 0 | 95.24', '0 | 365.75',
]
describe('Companywise Customerwise with a Sch Disc column', () => {
  it('reads and proves lines against subtotals and the grand total', () => {
    const r = parseRsmGrid([...head, ...body, 'Total Sale Value : 0 | 1051.47'])
    expect(r.ok).toBe(true)
    if (r.ok) { expect(r.rows).toHaveLength(3); expect(r.chemists).toBe(2); expect(r.rows[0].chemist_code).toBe('DP1165'); expect(r.total).toBe(1051.47) }
  })
  it('refuses when the grand total does not match', () => {
    expect(parseRsmGrid([...head, ...body, 'Total Sale Value : 0 | 1000.00']).ok).toBe(false)
  })
  it('refuses when a subtotal does not match', () => {
    const bad = [...body]; bad[2] = '0 | 600.00'
    expect(parseRsmGrid([...head, ...bad, 'Total Sale Value : 0 | 1051.47']).ok).toBe(false)
  })
})
