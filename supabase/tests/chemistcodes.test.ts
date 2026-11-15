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
  it('matches by code first, even when the name differs', () => {
    const idx = buildIndex([ph('a', 'Sri Ram Medicals'), ph('b', 'Other')], [], [{ distributor_id: D, pharmacy_id: 'a', distributor_code: '104522' }])
    const m = matchPharmacy(idx, 'S R MEDICAL STORE 104522', null, 85, null, D)
    expect(m).toMatchObject({ status: 'matched', pharmacyId: 'a', method: 'code' })
  })
  it('does not use another distributor’s code', () => {
    const idx = buildIndex([ph('a', 'Sri Ram Medicals')], [], [{ distributor_id: 'dist-2', pharmacy_id: 'a', distributor_code: '104522' }])
    expect(matchPharmacy(idx, 'Unknown shop 104522', null, 85, null, D).status).toBe('exception')
  })
  it('falls back to the name when the code is unknown', () => {
    const idx = buildIndex([ph('a', 'Sri Ram Medicals')], [], [])
    expect(matchPharmacy(idx, 'Sri Ram Medicals 999999', null, 85, null, D)).not.toMatchObject({ method: 'code' })
    expect(matchPharmacy(idx, 'Sri Ram Medicals', null, 85, null, D)).toMatchObject({ status: 'matched', method: 'alias' })
  })
  it('flags a code shared by two pharmacies', () => {
    const idx = buildIndex([ph('a', 'A'), ph('b', 'B')], [], [{ distributor_id: D, pharmacy_id: 'a', distributor_code: '1234' }, { distributor_id: D, pharmacy_id: 'b', distributor_code: '1234' }])
    expect(matchPharmacy(idx, 'X 1234', null, 85, null, D)).toMatchObject({ status: 'exception', kind: 'conflict' })
  })
})

describe('import specs', () => {
  it('requires the doctor code', () => {
    const p = parseTable('doctors', [['Doctor code', 'Name', 'MR name'], ['', 'Dr A', 'Ravi'], ['DR-1', 'Dr B', 'Ravi']])
    expect(p.rows).toHaveLength(1)
    expect(p.rows[0].v.mr_name).toBe('Ravi')
    expect(p.errors).toHaveLength(1)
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
