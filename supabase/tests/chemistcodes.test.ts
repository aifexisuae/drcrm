import { describe, it, expect } from 'vitest'
import { buildIndex, matchPharmacy, trailingCode } from '../../lib/statements/match'
import { parseTable, templateCsv } from '../../lib/import/rows'

const ph = (id: string, name: string) => ({ id, registered_name: name, trading_name: null, tax_id: null, active: true, address: null })
const D = 'dist-1'

describe('chemist code matching', () => {
  it('reads the trailing distributor code', () => {
    expect(trailingCode('SRI RAM MEDICALS JAYANAGAR 104522')).toBe('104522')
    expect(trailingCode('No code here')).toBeNull()
    expect(trailingCode('Shop 12 Main Road 560041 104522')).toBe('104522')
  })
  it('ignores the distributor code: a different name is not matched by the code alone', () => {
    const idx = buildIndex([ph('a', 'Sri Ram Medicals'), ph('b', 'Other')], [], [{ distributor_id: D, pharmacy_id: 'a', distributor_code: '104522' }])
    expect(matchPharmacy(idx, 'S R MEDICAL STORE 104522', null, 85, null, D)).not.toMatchObject({ method: 'code' })
  })
  it('compares the name only: the code printed after it is dropped', () => {
    const idx = buildIndex([ph('a', 'Sri Ram Medicals')], [], [])
    expect(matchPharmacy(idx, 'Sri Ram Medicals 104522', null, 85, null, D)).toMatchObject({ status: 'matched', pharmacyId: 'a', method: 'alias' })
    expect(matchPharmacy(idx, 'Sri Ram Medicals', null, 85, null, D)).toMatchObject({ status: 'matched', method: 'alias' })
  })
})

describe('import specs', () => {
  it('keeps the doctor code optional (blank = new doctor)', () => {
    const p = parseTable('doctors', [['Doctor code', 'Name', 'Territory', 'HQ', 'MR name'], ['', 'Dr A', 'Z', 'H', 'Ravi'], ['DR-1', 'Dr B', 'Z', 'H', 'Ravi']])
    expect(p.rows).toHaveLength(2)
    expect(p.rows[0].v.mr_name).toBe('Ravi')
    expect(p.errors).toHaveLength(0)
  })
  it('reads chemist codes and templates exist', () => {
    const p = parseTable('chemistcodes', [['Distributor', 'Chemist code', 'Pharmacy name'], ['Gulf Med', '104522', 'Sri Ram']])
    expect(p.rows[0].v.chemist_code).toBe('104522')
    expect(templateCsv('chemistcodes')).toContain('Chemist code')
  })
  it('mapping accepts chemist code instead of pharmacy code', () => {
    const p = parseTable('mappings', [['Doctor code', 'Distributor', 'Chemist code', 'Valid from'], ['DR-1', 'Gulf Med', '104522', '2026-07-01']])
    expect(p.rows).toHaveLength(1)
  })
})
