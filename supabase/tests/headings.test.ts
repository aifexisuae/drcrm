import { describe, it, expect } from 'vitest'
import { liftHeadingRows } from '@/lib/statements/headings'

const hdr = ['Product', 'Sale Qty', 'Free Qty', 'Rate', 'Value']
describe('liftHeadingRows', () => {
  it('adds a Chemist column from heading rows and drops the headings and totals', () => {
    const rows = [['Statement'], hdr, ['Ganesh Pharma, Mysore'], ['A', '5', '0', '10', '50'], ['B', '2', '1', '20', '40'], ['Total', '', '', '', '90'], ['Balaji Medicals'], ['C', '1', '0', '5', '5']]
    const out = liftHeadingRows(rows)
    expect(out[1]).toEqual(['Chemist', ...hdr])
    expect(out.slice(2).map(r => r[0])).toEqual(['Ganesh Pharma, Mysore', 'Ganesh Pharma, Mysore', 'Balaji Medicals'])
    expect(out).toHaveLength(5)
  })
  it('leaves a file that already has a chemist column alone', () => {
    const rows = [['Chemist', ...hdr], ['X', 'A', '1', '0', '1', '1']]
    expect(liftHeadingRows(rows)).toBe(rows)
  })
  it('leaves a file without heading rows alone', () => {
    const rows = [hdr, ['A', '5', '0', '10', '50']]
    expect(liftHeadingRows(rows)).toBe(rows)
  })
})
