import { describe, it, expect } from 'vitest'
import { buildIndex, matchPharmacy, nameOnly, withoutLeadingCode } from '@/lib/statements/match'

const ph = (id: string, n: string) => ({ id, registered_name: n, trading_name: null, tax_id: null, active: true })

describe('chemist name with a customer code at the front', () => {
  it('removes a leading code with a digit, keeps real words', () => {
    expect(withoutLeadingCode('AM5412 GANESH MEDICAL KANKANADY')).toBe('GANESH MEDICAL KANKANADY')
    expect(withoutLeadingCode('55898 CANARA PHARA UDUPI')).toBe('CANARA PHARA UDUPI')
    expect(withoutLeadingCode('69SGS SRI GANESH MEDICALS')).toBe('SRI GANESH MEDICALS')
    expect(withoutLeadingCode('SRI GANESH MEDICALS')).toBe('SRI GANESH MEDICALS')
    expect(withoutLeadingCode('AM5412')).toBe('AM5412')
    expect(nameOnly('AM5412 GANESH MEDICAL 104522')).toBe('GANESH MEDICAL')
  })
  it('the code never changes the result: same chemist with and without it', () => {
    const idx = buildIndex([ph('a', 'Ganesh Medical Kankanady,Mangalore Kankanady'), ph('b', 'Canara Pharma Udupi')], [])
    const a = matchPharmacy(idx, 'AM5412 GANESH MEDICAL KANKANADY,MANGALORE KANKANADY', null, 85)
    const b = matchPharmacy(idx, 'GANESH MEDICAL KANKANADY,MANGALORE KANKANADY', null, 85)
    const c = matchPharmacy(idx, 'AM5412 GANESH MEDICAL KANKANADY MANGALORE KANKANADY', null, 85)
    for (const r of [a, b, c]) expect(r).toMatchObject({ status: 'matched', pharmacyId: 'a' })
  })
  it('a name saved as alias together with its code still matches exactly', () => {
    const idx = buildIndex([ph('a', 'Other Name')], [{ pharmacy_id: 'a', normalized: 'am5412 ganesh medical' }])
    expect(matchPharmacy(idx, 'AM5412 GANESH MEDICAL', null, 85)).toMatchObject({ status: 'matched', pharmacyId: 'a', confidence: 100 })
  })
  it('unrelated chemist is still not matched', () => {
    const idx = buildIndex([ph('a', 'Ganesh Medical Kankanady')], [])
    expect(matchPharmacy(idx, 'AM9999 SAANVI MEDICALS BENDOORWELL', null, 85).status).toBe('exception')
  })
})
