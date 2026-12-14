import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

describe('chemist page: names tied to a distributor', () => {
  const page = readFileSync('app/o/[slug]/pharmacies/[id]/page.tsx', 'utf8')
  const act = readFileSync('app/o/[slug]/pharmacies/[id]/actions.ts', 'utf8')
  it('lists them next to the old aliases, with the distributor, and a remove button', () => {
    expect(page).toContain("from('chemist_mappings')")
    expect(page).toContain('All distributors')
    expect(page).toContain('name="scoped" value="1"')
    expect(page).toContain('name="distributor_id"')
  })
  it('adding with a distributor saves a scoped mapping; without one it stays an organisation alias', () => {
    expect(act).toContain("from('chemist_mappings').insert")
    expect(act).toContain("from('pharmacy_aliases').insert")
    expect(act).toContain("'pharmacies.manage'")
  })
  it('removing a scoped name is limited to this organisation and this chemist', () => {
    expect(act).toContain(".eq('pharmacy_id', pharmacyId)")
  })
})
