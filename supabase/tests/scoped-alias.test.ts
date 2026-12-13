import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { buildIndex, matchPharmacy } from '@/lib/statements/match'
import { mappingKey } from '@/lib/agents/chemist/pure'

const ph = (id: string, n: string) => ({ id, registered_name: n, trading_name: null, tax_id: null, active: true })
const master = [ph('a', 'Sri Ganesh Medicals Surathkal'), ph('b', 'Ganesh Pharma Bantwal')]
const scoped = [
  { distributor_id: 'ferns', pharmacy_id: 'a', normalized: mappingKey('CITY MEDICALS') },
  { distributor_id: 'other', pharmacy_id: 'b', normalized: mappingKey('CITY MEDICALS') },
]
const idxFor = (d: string) => buildIndex(master, scoped.filter(s => s.distributor_id === d), [])

describe('chemist names confirmed for one distributor', () => {
  it('the same printed name goes to different chemists at different distributors', () => {
    expect(matchPharmacy(idxFor('ferns'), 'CITY MEDICALS', null, 85)).toMatchObject({ status: 'matched', pharmacyId: 'a', confidence: 100 })
    expect(matchPharmacy(idxFor('other'), 'CITY MEDICALS', null, 85)).toMatchObject({ status: 'matched', pharmacyId: 'b', confidence: 100 })
  })
  it('a name confirmed for one distributor is not trusted at another', () => {
    const r = matchPharmacy(idxFor('third'), 'CITY MEDICALS', null, 85)
    expect(r.status).toBe('exception')
  })
  it('the customer code in front of the name does not matter', () => {
    expect(matchPharmacy(idxFor('ferns'), 'XY99 CITY MEDICALS', null, 85)).toMatchObject({ status: 'matched', pharmacyId: 'a' })
  })
  it('confirming a card saves for the distributor only, never organisation-wide', () => {
    const a = readFileSync('app/o/[slug]/exceptions/actions.ts', 'utf8')
    expect(a).not.toContain("from('pharmacy_aliases').insert")
    expect(a).toContain('d.decide(org.id')
    expect(a).toContain(".eq('distributor_id', line.distributor_id)")
    for (const f of ['lib/statements/pipeline.ts', 'app/o/[slug]/statements/actions.ts', 'app/o/[slug]/statements/[id]/page.tsx', 'app/o/[slug]/floating/actions.ts'])
      expect(readFileSync(f, 'utf8')).toContain('loadScopedAliases')
  })
})
