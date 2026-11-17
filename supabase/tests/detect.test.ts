import { describe, it, expect } from 'vitest'
import { detectDistributor } from '../../lib/agent/rules'

const D = [
  { id: 'rsm', name: 'RSM Pharma', aliases: ['RSM Pharma Private Limited'] },
  { id: 'sb', name: 'Sri Balaji Pharma Distributors' },
  { id: 'sb2', name: 'Sri Balaji' },
  { id: 'vj', name: 'Vijaya Drug House' },
]
const it0 = { filename: 'statement.pdf' }

describe('detecting the distributor from a file', () => {
  it('reads the name printed at the top of the file', () => {
    const r = detectDistributor('RSM PHARMA PRIVATE LIMITED\nPATTANAGERE,B\n\nCompanywise Customerwise Report', it0, D)
    expect(r).toMatchObject({ ok: true, id: 'rsm' })
  })
  it('matches an alias, ignoring case and punctuation', () => {
    expect(detectDistributor('Rsm Pharma, Private-Limited', it0, [{ id: 'x', name: 'Other Co', aliases: ['RSM PHARMA PRIVATE LIMITED'] }])).toMatchObject({ ok: true, id: 'x' })
  })
  it('a short name inside a longer one does not make it ambiguous: the longer wins', () => {
    expect(detectDistributor('SRI BALAJI PHARMA DISTRIBUTORS\nRajajinagar', it0, D)).toMatchObject({ ok: true, id: 'sb' })
  })
  it('two different distributors named in the file: refuses to choose', () => {
    const r = detectDistributor('Vijaya Drug House on behalf of RSM Pharma', it0, D)
    expect(r.ok).toBe(false)
  })
  it('matches whole words only', () => {
    expect(detectDistributor('Vijayanagar Drug Housekeeping', it0, D).ok).toBe(false)
  })
  it('falls back to sender, subject and file name when the file prints no name', () => {
    expect(detectDistributor('Item Sale Qty', { filename: 'oct.pdf', sender: 'Accounts <accounts@x.com>', subject: 'Vijaya Drug House October statement' }, D)).toMatchObject({ ok: true, id: 'vj' })
  })
  it('the file’s own text wins over the sender', () => {
    expect(detectDistributor('RSM PHARMA PRIVATE LIMITED', { filename: 'a.pdf', subject: 'Vijaya Drug House' }, D)).toMatchObject({ ok: true, id: 'rsm' })
  })
  it('unknown distributor: says so and what to do, never guesses', () => {
    const r = detectDistributor('ACME TRADERS\nreport', it0, D)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toMatch(/alias/i)
  })
  it('only the top of the file counts', () => {
    expect(detectDistributor('x'.repeat(2000) + ' Vijaya Drug House', it0, D).ok).toBe(false)
  })
  it('ignores very short names', () => {
    expect(detectDistributor('ab report', it0, [{ id: 'a', name: 'AB' }]).ok).toBe(false)
  })
})
