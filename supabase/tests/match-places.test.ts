import { describe, it, expect } from 'vitest'
import { similarity, matchPharmacy, buildIndex } from '@/lib/statements/match'

describe('city names do not make different shops look alike', () => {
  it('the reported case no longer scores 63.3', () => {
    const s = similarity('AM5903 M/S HIMANSHU MEDICAL,MANGALURU -575001 MANGALORE', 'Dermacare,Mangalore Mangalore')
    expect(s).toBeLessThan(50)
  })
  it('same shop with or without the city still matches', () => {
    expect(similarity('Dermacare Mangalore', 'Dermacare')).toBeGreaterThanOrEqual(95)
    expect(similarity('SAI MEDICALS, KANKANADY, MANGALORE -575002', 'Sai Medicals Kankanady')).toBeGreaterThanOrEqual(90)
  })
  it('a shop named only after its town keeps the town', () => {
    expect(similarity('Mangalore Medicals', 'Mangalore Medicals')).toBe(100)
    expect(similarity('Mangalore', 'Mangalore')).toBe(100)
  })
  it('PIN codes are ignored in the name score', () => {
    expect(similarity('City Pharma 575001', 'City Pharma')).toBeGreaterThanOrEqual(95)
  })
  it('end to end: unrelated shop in the same city is "no chemist resembles this name"', () => {
    const idx = buildIndex([{ id: 'p1', registered_name: 'Dermacare,Mangalore Mangalore', trading_name: null, tax_id: null, active: true }], [])
    const r = matchPharmacy(idx, 'AM5903 M/S HIMANSHU MEDICAL,MANGALURU -575001 MANGALORE', null, 85)
    expect(r.status).toBe('exception')
    expect((r as { kind: string }).kind).toBe('unmatched')
  })
})
