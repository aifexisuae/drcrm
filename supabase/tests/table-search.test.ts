import { describe, it, expect } from 'vitest'
import { rowMatches, clean } from '../../components/TableSearch'

const hit = (row: string, q: string) => { const t = clean(row); return rowMatches(t, t.split(' '), clean(q).split(' ').filter(Boolean)) }
describe('fuzzy table search', () => {
  const row = 'BALAJI MEDICAL CENTER, MAHALAKSHMI LAYOUT 008016 Bengaluru'
  it('finds a row from part of a word, in any order', () => {
    expect(hit(row, 'mahalak')).toBe(true)
    expect(hit(row, 'layout balaji')).toBe(true)
    expect(hit(row, '8016')).toBe(true)
  })
  it('forgives a typo or two', () => {
    expect(hit(row, 'balaji medicl')).toBe(true)
    expect(hit(row, 'bangalore')).toBe(false)
    expect(hit(row, 'mahalakshmy')).toBe(true)
    expect(hit('ALOCERENE CREAM 50gm F0002', 'alocerine')).toBe(true)
  })
  it('does not match unrelated words', () => {
    expect(hit(row, 'pharmacy')).toBe(false)
    expect(hit(row, 'zzzz')).toBe(false)
  })
  it('every typed word must match', () => {
    expect(hit(row, 'balaji ganesh')).toBe(false)
  })
})
